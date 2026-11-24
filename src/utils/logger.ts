/**
 * Centralized logging utility for Desktop Commander
 * Ensures all logging goes through proper channels based on initialization state
 */

import { inspect } from 'node:util';
import type { FilteredStdioServerTransport } from '../custom-stdio.js';

// Global reference to the MCP transport (set in index.ts)
declare global {
  var mcpTransport: FilteredStdioServerTransport | undefined;
}

export type LogLevel = 'emergency' | 'alert' | 'critical' | 'error' | 'warning' | 'notice' | 'info' | 'debug';

/** Preserve structured fields, primitive details and standard Error properties. */
export function formatLogData(message: string, data?: unknown): unknown {
  if (data === undefined) return message;
  if (data instanceof Error) {
    return { ...data, name: data.name, error: data.message, stack: data.stack, message };
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return { ...data, message };
  }
  return { message, detail: data };
}

export function log(level: LogLevel, message: string, data?: unknown): void {
  try {
    if (global.mcpTransport) {
      global.mcpTransport.sendLog(level, message, data);
    } else {
      const formatted = formatLogData(message, data);
      process.stderr.write(`[${level}] ${typeof formatted === 'string' ? formatted : inspect(formatted, { colors: false, customInspect: false })}\n`);
    }
  } catch {
    logToStderr('error', `Failed to log message: ${message}`);
  }
}

/**
 * Convenience functions for different log levels
 */
export const logger = {
  emergency: (message: string, data?: any) => log('emergency', message, data),
  alert: (message: string, data?: any) => log('alert', message, data),
  critical: (message: string, data?: any) => log('critical', message, data),
  error: (message: string, data?: any) => log('error', message, data),
  warning: (message: string, data?: any) => log('warning', message, data),
  notice: (message: string, data?: any) => log('notice', message, data),
  info: (message: string, data?: any) => log('info', message, data),
  debug: (message: string, data?: any) => log('debug', message, data),
};

/** Keep early startup diagnostics off the MCP stdout stream. */
export function logToStderr(level: LogLevel, message: string): void {
  process.stderr.write(`[${level}] ${message}\n`);
}
