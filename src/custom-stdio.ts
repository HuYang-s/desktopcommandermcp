import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import process from "node:process";
import { formatWithOptions } from "node:util";
import type { LogLevel } from './utils/logger.js';
import { formatLogData } from './utils/logger.js';

const MAX_BUFFERED_MESSAGES = 128;
const MAX_BUFFERED_BYTES = 256 * 1024;
const MAX_PENDING_NOTIFICATION_BYTES = 512 * 1024;
const MAX_PENDING_NOTIFICATIONS = 256;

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
  private pendingNotificationBytes = 0;
  private pendingNotifications = 0;
  private droppedNotifications = 0;
  private outputFailed = false;
  private closed = false;
  private clientName = 'unknown';
  private disableNotifications = false;

  constructor() {
    super();
    this.setupConsoleRedirection();
    this.setupStdoutFiltering();
    process.stdout.on('error', this.onOutputError);
  }

  private onOutputError = (error: Error) => {
    if (this.outputFailed) return;
    this.outputFailed = true;
    try {
      this.onerror?.(error);
    } finally {
      void this.close().catch(() => {});
    }
  };

  override async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await super.close();
  }

  /** Only messages sent through the transport can write protocol frames. */
  override send(message: JSONRPCMessage): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.closed || this.outputFailed || process.stdout.destroyed) {
        reject(new Error('MCP stdout is closed'));
        return;
      }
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

  /** Best-effort notifications must not accumulate behind a slow client.
   * Protocol responses still use send() and are never dropped by this limit.
   */
  private tryWriteNotification(frame: string): boolean {
    if (this.closed || this.outputFailed || process.stdout.destroyed) return false;
    const bytes = Buffer.byteLength(frame);
    if (this.pendingNotifications >= MAX_PENDING_NOTIFICATIONS ||
        Math.max(this.pendingNotificationBytes, process.stdout.writableLength) + bytes > MAX_PENDING_NOTIFICATION_BYTES) {
      return false;
    }
    this.pendingNotifications++;
    this.pendingNotificationBytes += bytes;
    try {
      this.originalStdoutWrite.call(process.stdout, frame, 'utf8', (error?: Error | null) => {
        this.pendingNotifications--;
        this.pendingNotificationBytes -= bytes;
        if (error) this.onOutputError(error);
      });
      return true;
    } catch (error) {
      this.pendingNotifications--;
      this.pendingNotificationBytes -= bytes;
      this.onOutputError(error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }

  private writeNotification(frame: string) {
    if (this.droppedNotifications > 0) {
      const count = this.droppedNotifications;
      if (this.tryWriteNotification(this.logFrame('warning', `${count} notifications suppressed due to stdout backpressure or size`))) {
        this.droppedNotifications = 0;
      }
    }
    if (!this.tryWriteNotification(frame)) this.droppedNotifications++;
  }

  private queueLog(level: LogLevel, data: unknown) {
    if (this.closed || this.outputFailed || this.disableNotifications) return;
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
    process.stdout.off('error', this.onOutputError);
    Object.assign(console, this.originalConsole);
    process.stdout.write = this.originalStdoutWrite;
    this.messageBuffer = [];
    this.bufferedBytes = 0;
    this.droppedMessages = 0;
  }
}
