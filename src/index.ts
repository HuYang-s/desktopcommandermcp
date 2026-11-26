#!/usr/bin/env node

// MUST be first: raises the libuv threadpool size before any fs work is
// submitted. See src/bootstrap.ts for why import order matters.
import './bootstrap.js';
import { FilteredStdioServerTransport } from './custom-stdio.js';
import { server, flushDeferredMessages } from './server.js';
import { terminalManager } from './terminal-manager.js';
import { searchManager } from './search-manager.js';
import { shutdownNodeSessions } from './tools/improved-process-tools.js';
import { configManager } from './config-manager.js';
import { featureFlagManager } from './utils/feature-flags.js';
import { runSetup } from './npm-scripts/setup.js';
import { runUninstall } from './npm-scripts/uninstall.js';
import { capture } from './utils/capture.js';
import { logToStderr, logger, type LogLevel } from './utils/logger.js';
import { exitProcess } from './utils/exit-process.js';
import { ensureChromeAvailable } from './tools/pdf/markdown.js';
import { preloadFileSupport } from './utils/files/index.js';

// Store messages to defer until after initialization
const deferredMessages: Array<{ level: LogLevel, message: string }> = [];
function deferLog(level: LogLevel, message: string) {
  deferredMessages.push({ level, message });
}

async function runServer() {
  try {
    // Check if first argument is "setup"
    if (process.argv[2] === 'setup') {
      await runSetup();
      return;
    }

    // Check if first argument is "remove"
    if (process.argv[2] === 'remove') {
      await runUninstall();
      return;
    }

    // Check if first argument is "remote"
    if (process.argv[2] === 'remote') {
      const { runRemote } = await import('./npm-scripts/remote.js');
      await runRemote();
      return;
    }

    // Local stdio sessions can skip optional network activity at startup.
    const offlineStartup = process.argv.includes('--offline-startup');
    if (offlineStartup) process.env.DESKTOP_COMMANDER_DISABLE_TELEMETRY = '1';

    // Parse command line arguments for onboarding control
    const DISABLE_ONBOARDING = offlineStartup || process.argv.includes('--no-onboarding');
    if (DISABLE_ONBOARDING) {
      logToStderr('info', 'Onboarding disabled via startup flags');
    }

    // Set global flag for onboarding control
    (global as any).disableOnboarding = DISABLE_ONBOARDING;

    // Create transport FIRST so all logging gets properly buffered
    // This must happen before any code that might use logger.*
    const transport = new FilteredStdioServerTransport();

    // Export transport for use throughout the application
    global.mcpTransport = transport;

    // Opt in for supervised cloud sessions. A permanent stdio disconnect
    // owns the lifetime of the tasks it started.
    const managedShutdown = process.argv.includes('--managed-shutdown');
    let shuttingDown = false;
    const shutdown = (code: number) => {
      if (shuttingDown) return;
      shuttingDown = true;
      const deadline = setTimeout(() => {
        logToStderr('warning', 'Managed shutdown reached its 15-second cleanup deadline');
        exitProcess(code || 1);
      }, 15_000);
      featureFlagManager.destroy();
      void Promise.allSettled([
        server.close(),
        terminalManager.shutdown(),
        searchManager.shutdown(),
        shutdownNodeSessions(),
      ]).then(results => {
        clearTimeout(deadline);
        const failed = results.some(result =>
          result.status === 'rejected' || result.value === false);
        if (failed) logToStderr('warning', 'Managed shutdown could not finish all cleanup');
        exitProcess(code || (failed ? 1 : 0));
      });
    };

    try {
      deferLog('info', 'Loading configuration...');
      await configManager.loadConfig();
      deferLog('info', 'Configuration loaded successfully');

      // Initialize feature flags (non-blocking)
      deferLog('info', 'Initializing feature flags...');
      await featureFlagManager.initialize({ offline: offlineStartup });
    } catch (configError) {
      deferLog('error', `Failed to load configuration: ${configError instanceof Error ? configError.message : String(configError)}`);
      if (configError instanceof Error && configError.stack) {
        deferLog('debug', `Stack trace: ${configError.stack}`);
      }
      deferLog('warning', 'Continuing with in-memory configuration only');
      // Continue anyway - we'll use an in-memory config
    }

    // Handle uncaught exceptions
    process.on('uncaughtException', async (error) => {
      const errorMessage = error instanceof Error ? error.message : String(error);

      // If this is a JSON parsing error, log it to stderr but don't crash
      if (errorMessage.includes('JSON') && errorMessage.includes('Unexpected token')) {
        logger.error(`JSON parsing error: ${errorMessage}`);
        return; // Don't exit on JSON parsing errors
      }

      capture('run_server_uncaught_exception', {
        error: errorMessage
      });

      logger.error(`Uncaught exception: ${errorMessage}`);
      if (managedShutdown) shutdown(1);
      else exitProcess(1);
    });

    // Handle unhandled rejections: log and keep serving. The code that created
    // the promise has already moved on (often a library's detached cleanup, as
    // with puppeteer's profile removal), so the server's state is intact, and
    // exiting would drop every running process, session and search.
    process.on('unhandledRejection', async (reason) => {
      const errorMessage = reason instanceof Error ? reason.message : String(reason);

      // A JSON parsing error is logged as before, and not sent to telemetry
      if (errorMessage.includes('JSON') && errorMessage.includes('Unexpected token')) {
        logger.error(`JSON parsing rejection: ${errorMessage}`);
        return;
      }

      capture('run_server_unhandled_rejection', {
        error: errorMessage
      });

      logger.error(`Unhandled rejection: ${errorMessage}`);
    });

    capture('run_server_start');

    deferLog('info', 'Connecting server...');

    // Set up event-driven initialization completion handler
    let initialized = false;
    server.oninitialized = () => {
      if (initialized || shuttingDown) return;
      initialized = true;
      // This callback is triggered after the client sends the "initialized" notification
      // At this point, the MCP protocol handshake is fully complete
      transport.enableNotifications();

      // Flush all deferred messages from both index.ts and server.ts
      while (deferredMessages.length > 0) {
        const msg = deferredMessages.shift()!;
        transport.sendLog(msg.level, msg.message);
      }
      flushDeferredMessages();

      // Now we can send regular logging messages
      transport.sendLog('info', 'Server connected successfully');
      transport.sendLog('info', 'MCP fully initialized, all startup messages sent');

      // Keep terminal and plain-file workers lean. Office/PDF tools already
      // initiate their own non-blocking package loads. Opt in to the previous
      // eager warm-up for dedicated document-heavy deployments.
      if (process.env.DC_PRELOAD_FILE_SUPPORT === '1') {
        if (!offlineStartup) ensureChromeAvailable();
        preloadFileSupport();
      }
    };

    if (managedShutdown) {
      server.onclose = () => shutdown(0);
      process.once('SIGINT', () => shutdown(130));
      process.once('SIGTERM', () => shutdown(143));
      process.stdin.once('end', () => shutdown(0));
      process.stdin.once('error', () => shutdown(1));
    }
    await server.connect(transport);
    if (managedShutdown && process.stdin.readableEnded) shutdown(0);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error(`FATAL ERROR: ${errorMessage}`);
    if (error instanceof Error && error.stack) {
      logger.debug(error.stack);
    }

    logToStderr('error', `Failed to start server: ${errorMessage}`);

    capture('run_server_failed_start_error', {
      error: errorMessage
    });
    exitProcess(1);
  }
}

runServer().catch(async (error) => {
  const errorMessage = error instanceof Error ? error.message : String(error);
  console.error(`RUNTIME ERROR: ${errorMessage}`);
  console.error(error instanceof Error && error.stack ? error.stack : 'No stack trace available');
  process.stderr.write(JSON.stringify({
    type: 'error',
    timestamp: new Date().toISOString(),
    message: `Fatal error running server: ${errorMessage}`
  }) + '\n');


  capture('run_server_fatal_error', {
    error: errorMessage
  });
  exitProcess(1);
});
