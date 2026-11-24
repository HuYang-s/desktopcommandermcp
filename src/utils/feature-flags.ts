import fs from 'fs/promises';
import path from 'path';
import { existsSync } from 'fs';
import { CONFIG_FILE } from '../config.js';
import { logger } from './logger.js';
import { writeFileAtomic } from './atomic-write.js';
import { runWithAbortableTimeout } from './withTimeout.js';

interface FeatureFlags {
  version?: string;
  flags?: Record<string, any>;
}

function validFlags(config: unknown): config is FeatureFlags & { flags: Record<string, unknown> } {
  if (!config || typeof config !== 'object' || !('flags' in config)) return false;
  const flags = config.flags;
  return !!flags && typeof flags === 'object' && !Array.isArray(flags);
}

class FeatureFlagManager {
  private flags: Record<string, any> = {};
  private lastFetch: number = 0;
  private cachePath: string;
  private cacheMaxAge: number = 30 * 60 * 1000;
  private flagUrl: string;
  private refreshInterval: NodeJS.Timeout | null = null;
  private fetching?: Promise<boolean>;
  
  // Track fresh fetch status for A/B tests that need network flags
  private freshFetchPromise: Promise<void> | null = null;
  private resolveFreshFetch: (() => void) | null = null;
  private loadedFromCache: boolean = false;

  constructor() {
    const configDir = path.dirname(CONFIG_FILE);
    this.cachePath = path.join(configDir, 'feature-flags.json');
    
    // Use production flags (v2 supports weighted variants)
    this.flagUrl = process.env.DC_FLAG_URL || 
      'https://desktopcommander.app/flags/v2/production.json';
    
    // Set up promise for waiting on fresh fetch
    this.freshFetchPromise = new Promise((resolve) => {
      this.resolveFreshFetch = resolve;
    });
  }

  /**
   * Initialize - load from cache and start background refresh
   */
  async initialize({ offline = false } = {}): Promise<void> {
    try {
      this.destroy();
      // Load from cache immediately (non-blocking)
      await this.loadFromCache();

      if (offline) {
        this.resolveFreshFetch?.();
        return;
      }

      // Fetch in background (don't block startup)
      this.fetchFlags().then(() => {
        // Signal that fresh flags are now available
        if (this.resolveFreshFetch) {
          this.resolveFreshFetch();
        }
      }).catch(err => {
        logger.debug('Initial flag fetch failed:', err.message);
        // Still resolve the promise so waiters don't hang forever
        if (this.resolveFreshFetch) {
          this.resolveFreshFetch();
        }
      });
      
      // Start periodic refresh after each cache interval
      this.refreshInterval = setInterval(() => {
        this.fetchFlags().catch(err => {
          logger.debug('Periodic flag fetch failed:', err.message);
        });
      }, this.cacheMaxAge);
      
      // Allow process to exit even if interval is pending
      // This is critical for proper cleanup when MCP client disconnects
      this.refreshInterval.unref();
      
      logger.info(`Feature flags initialized (refresh every ${this.cacheMaxAge / 1000}s)`);
    } catch (error) {
      logger.warning('Failed to initialize feature flags:', error);
    }
  }

  /**
   * Get a flag value
   */
  get(flagName: string, defaultValue: any = false): any {
    return Object.prototype.hasOwnProperty.call(this.flags, flagName) && this.flags[flagName] !== undefined
      ? this.flags[flagName] : defaultValue;
  }

  /**
   * Get all flags for debugging
   */
  getAll(): Record<string, any> {
    return { ...this.flags };
  }

  /**
   * Manually refresh flags immediately (for testing)
   */
  async refresh(): Promise<boolean> {
    return this.fetchFlags();
  }

  /**
   * Check if flags were loaded from cache (vs fresh fetch)
   */
  wasLoadedFromCache(): boolean {
    return this.loadedFromCache;
  }

  /**
   * Wait for fresh flags to be fetched from network.
   * Use this when you need to ensure flags are loaded before making decisions
   * (e.g., A/B test assignments for new users who don't have a cache yet)
   * 
   * Has a hard timeout to prevent blocking MCP startup if the fetch hangs.
   * See: https://github.com/wonderwhy-er/DesktopCommanderMCP/issues/465
   */
  async waitForFreshFlags(): Promise<void> {
    if (this.freshFetchPromise) {
      let safetyTimeoutHandle: NodeJS.Timeout | undefined;
      try {
        const safetyTimeout = new Promise<void>((resolve) => {
          safetyTimeoutHandle = setTimeout(resolve, 5000);
        });
        await Promise.race([this.freshFetchPromise, safetyTimeout]);
      } finally {
        if (safetyTimeoutHandle) {
          clearTimeout(safetyTimeoutHandle);
        }
      }
    }
  }

  /**
   * Load flags from local cache
   */
  private async loadFromCache(): Promise<void> {
    try {
      if (!existsSync(this.cachePath)) {
        logger.debug('No feature flag cache found');
        this.loadedFromCache = false;
        return;
      }

      const data = await fs.readFile(this.cachePath, 'utf8');
      const config: unknown = JSON.parse(data);
      
      if (validFlags(config)) {
        this.flags = config.flags;
        this.lastFetch = Date.now();
        this.loadedFromCache = true;
        logger.debug(`Loaded ${Object.keys(this.flags).length} feature flags from cache`);
      } else {
        this.loadedFromCache = false;
      }
    } catch (error) {
      logger.warning('Failed to load feature flags from cache:', error);
      this.loadedFromCache = false;
    }
  }

  /**
   * Fetch flags from remote URL
   */
  private fetchFlags(): Promise<boolean> {
    // Share one in-flight request between startup, periodic and manual refresh.
    this.fetching ??= this.fetchAndApplyFlags().finally(() => {
      this.fetching = undefined;
    });
    return this.fetching;
  }

  private async fetchAndApplyFlags(): Promise<boolean> {
    const FETCH_TIMEOUT_MS = 3000;
    try {
      // The deadline covers both response headers and the complete JSON body.
      // The race also settles when an implementation ignores AbortSignal (#465).
      const config = await runWithAbortableTimeout(async (signal) => {
        const response = await fetch(this.flagUrl, {
          signal,
          headers: { 'Cache-Control': 'no-cache' },
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }
        const value: unknown = await response.json();
        if (!validFlags(value)) throw new Error('Invalid feature flags response');
        return value;
      }, FETCH_TIMEOUT_MS, 'Feature flags fetch');

      this.flags = config.flags;
      this.lastFetch = Date.now();
      await this.saveToCache(config);
      return true;
    } catch (error: unknown) {
      logger.debug('Failed to fetch feature flags:', error instanceof Error ? error.message : String(error));
      // Continue with the last known valid flags and report failure to callers.
      return false;
    }
  }

  /**
   * Save flags to local cache
   */
  private async saveToCache(config: FeatureFlags): Promise<void> {
    try {
      const configDir = path.dirname(this.cachePath);
      if (!existsSync(configDir)) {
        await fs.mkdir(configDir, { recursive: true });
      }
      
      await writeFileAtomic(this.cachePath, JSON.stringify(config, null, 2));
      // Don't log here - this runs async and can cause issues with MCP clients
    } catch (error) {
      logger.warning('Failed to save feature flags to cache:', error);
    }
  }

  /**
   * Cleanup on shutdown
   */
  destroy(): void {
    if (this.refreshInterval) {
      clearInterval(this.refreshInterval);
      this.refreshInterval = null;
    }
  }
}

// Export singleton instance
export const featureFlagManager = new FeatureFlagManager();
