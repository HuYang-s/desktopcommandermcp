import type { ServerResult } from '../types.js';

const boundedReads = new Set(['read_file', 'read_multiple_files', 'list_directory', 'get_file_info', 'get_more_search_results', 'list_searches', 'list_processes', 'list_sessions', 'get_config', 'get_usage_stats', 'get_recent_tool_calls']);
const errorResult = (text: string): ServerResult => ({ isError: true, content: [{type:'text',text}] });

// The slot remains occupied until the underlying operation settles, even after
// timeout/cancellation has been returned to the caller. Abort-aware I/O should
// settle promptly; CPU-bound parsers that ignore AbortSignal remain accounted for.
export class ManagedReadBudget {
  private active = 0;
  constructor(private readonly timeoutMs = 180000, private readonly capacity = 4) {}

  async run(name: string, operation: (signal: AbortSignal) => Promise<ServerResult>, parentSignal?: AbortSignal): Promise<ServerResult> {
    if (parentSignal?.aborted) {
      return errorResult('Managed operation cancelled by the MCP client before execution.');
    }
    if (!boundedReads.has(name)) {
      return operation(parentSignal ?? new AbortController().signal);
    }
    if (this.active >= this.capacity) {
      return errorResult('Managed read capacity reached. Wait for pending reads or request a smaller range.');
    }

    this.active++;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let parentAbortListener: (() => void) | undefined;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (parentSignal && parentAbortListener) parentSignal.removeEventListener('abort', parentAbortListener);
    };

    const pending = Promise.resolve()
      .then(() => operation(controller.signal))
      .finally(() => {
        this.active--;
        cleanup();
      });

    const deadline = new Promise<ServerResult>(resolve => {
      timer = setTimeout(() => {
        const reason = new Error('Managed read deadline reached');
        resolve(errorResult('Managed read deadline reached. The underlying operation received an abort signal; non-cancellable parsers may continue until they settle.'));
        controller.abort(reason);
      }, this.timeoutMs);
    });

    const cancelled = new Promise<ServerResult>(resolve => {
      if (!parentSignal) return;
      parentAbortListener = () => {
        resolve(errorResult('Managed read cancelled by the MCP client. The underlying operation received an abort signal; non-cancellable parsers may continue until they settle.'));
        controller.abort(parentSignal.reason ?? new Error('MCP request cancelled'));
      };
      if (parentSignal.aborted) parentAbortListener();
      else parentSignal.addEventListener('abort', parentAbortListener, { once: true });
    });

    try {
      return await Promise.race([pending, deadline, cancelled]);
    } finally {
      cleanup();
    }
  }
}
