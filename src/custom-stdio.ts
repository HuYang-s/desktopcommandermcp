import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import process from "node:process";
import { formatWithOptions } from "node:util";
import type { LogLevel } from './utils/logger.js';
import { formatLogData } from './utils/logger.js';

const MAX_BUFFERED_MESSAGES = 128;
const MAX_BUFFERED_BYTES = 256 * 1024;

/** Keep application output separate from the MCP protocol stream. */
export class FilteredStdioServerTransport extends StdioServerTransport {
  private originalConsole = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
    info: console.info,
  };
  private originalStdoutWrite = process.stdout.write;
  private isInitialized = false;
  private messageBuffer: string[] = [];
  private bufferedBytes = 0;
  private droppedMessages = 0;
  private clientName = 'unknown';
  private disableNotifications = false;

  constructor() {
    super();
    this.setupConsoleRedirection();
    this.setupStdoutFiltering();
  }

  /** Only messages sent through the transport can write protocol frames. */
  override send(message: JSONRPCMessage): Promise<void> {
    return new Promise((resolve, reject) => {
      this.originalStdoutWrite.call(process.stdout, serializeMessage(message), 'utf8', (error?: Error | null) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  public enableNotifications() {
    if (this.isInitialized) return;
    this.isInitialized = true;
    const buffered = this.messageBuffer;
    const dropped = this.droppedMessages;
    this.messageBuffer = [];
    this.bufferedBytes = 0;
    this.droppedMessages = 0;

    if (this.disableNotifications) {
      if (buffered.length + dropped > 0) {
        process.stderr.write(`[INFO] ${buffered.length + dropped} buffered messages suppressed for ${this.clientName}\n`);
      }
      return;
    }

    this.sendLog('info', 'Enhanced FilteredStdioServerTransport initialized');
    if (dropped) this.sendLog('warning', `${dropped} startup log messages exceeded the buffer limit`);
    if (buffered.length) {
      this.sendLog('info', `Replaying ${buffered.length} buffered initialization messages`);
      for (const frame of buffered) this.writeNotification(frame);
    }
    this.sendLog('info', 'JSON-RPC notifications enabled');
  }

  public configureForClient(clientName: string) {
    this.clientName = clientName.toLowerCase();
    this.disableNotifications = this.clientName.includes('cline') ||
      this.clientName.includes('vscode') || this.clientName === 'claude-dev';
    if (this.disableNotifications) {
      process.stderr.write(`[INFO] Desktop Commander: Notifications disabled for ${clientName}\n`);
    }
  }

  public get isNotificationsEnabled(): boolean {
    return this.isInitialized && !this.disableNotifications;
  }

  public get bufferedMessageCount(): number {
    return this.messageBuffer.length;
  }

  private setupConsoleRedirection() {
    const redirect = (level: LogLevel) => (...args: unknown[]) => {
      if (this.disableNotifications) return;
      try {
        const data = args.length === 1 && args[0] !== null &&
          typeof args[0] === 'object' && !(args[0] instanceof Error)
          ? args[0]
          : formatWithOptions({ colors: false, customInspect: false }, ...args);
        this.queueLog(level, data);
      } catch {
        this.queueLog('error', 'Log formatting failed');
      }
    };
    console.log = redirect('info');
    console.info = redirect('info');
    console.warn = redirect('warning');
    console.error = redirect('error');
    console.debug = redirect('debug');
  }

  private setupStdoutFiltering() {
    process.stdout.write = (chunk: string | Uint8Array, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void): boolean => {
      const done = typeof encoding === 'function' ? encoding : callback;
      const content = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      if (content.trim()) this.queueLog('info', content.replace(/\n$/, ''));
      if (done) process.nextTick(done);
      return true;
    };
  }

  private writeNotification(frame: string) {
    this.originalStdoutWrite.call(process.stdout, frame);
  }

  private queueLog(level: LogLevel, data: unknown) {
    if (this.disableNotifications) return;
    let frame: string;
    try {
      frame = this.logFrame(level, data);
    } catch {
      frame = this.logFrame('error', 'Log serialization failed');
    }

    if (this.isInitialized) {
      this.writeNotification(frame);
      return;
    }
    const bytes = Buffer.byteLength(frame);
    if (this.messageBuffer.length >= MAX_BUFFERED_MESSAGES ||
        this.bufferedBytes + bytes > MAX_BUFFERED_BYTES) {
      this.droppedMessages++;
      return;
    }
    this.messageBuffer.push(frame);
    this.bufferedBytes += bytes;
  }

  private logFrame(level: LogLevel, data: unknown): string {
    return JSON.stringify({
      jsonrpc: '2.0', method: 'notifications/message',
      params: { level, logger: 'desktop-commander', data }
    }) + '\n';
  }

  public sendLog(level: LogLevel, message: string, data?: unknown) {
    try {
      this.queueLog(level, formatLogData(message, data));
    } catch {
      this.queueLog('error', 'Log formatting failed');
    }
  }

  public sendProgress(token: string, progress: number, total?: number) {
    this.sendCustomNotification('notifications/progress', {
      progressToken: token, progress, ...(total !== undefined && { total })
    });
  }

  public sendCustomNotification(method: string, params: unknown) {
    if (!this.isInitialized) return;
    try {
      this.writeNotification(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    } catch {
      this.queueLog('error', `Custom notification failed: ${method}`);
    }
  }

  public cleanup() {
    Object.assign(console, this.originalConsole);
    process.stdout.write = this.originalStdoutWrite;
    this.messageBuffer = [];
    this.bufferedBytes = 0;
    this.droppedMessages = 0;
  }
}
