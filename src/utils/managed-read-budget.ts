import type { ServerResult } from '../types.js';

const boundedReads = new Set(['read_file', 'read_multiple_files', 'list_directory', 'get_file_info', 'get_more_search_results', 'list_searches', 'list_processes', 'list_sessions', 'get_config', 'get_usage_stats', 'get_recent_tool_calls']);
const errorResult = (text: string): ServerResult => ({ isError: true, content: [{type:'text',text}] });

// The slot remains occupied until the underlying operation settles, even if
// the client has received a deadline error. No unbounded queue or retries.
export class ManagedReadBudget {
  private active = 0;
  constructor(private readonly timeoutMs = 20000, private readonly capacity = 4) {}
  async run(name: string, operation: () => Promise<ServerResult>): Promise<ServerResult> {
    if (!boundedReads.has(name)) return operation();
    if (this.active >= this.capacity) return errorResult('Managed read capacity reached. Wait for pending reads or request a smaller range.');
    this.active++;
    const pending = Promise.resolve().then(operation).finally(() => { this.active--; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([pending, new Promise<ServerResult>(resolve => {
        timer = setTimeout(() => resolve(errorResult('Managed read deadline reached. No complete result returned. Try a smaller range after the pending read settles.')), this.timeoutMs);
      })]);
    } finally { if (timer) clearTimeout(timer); }
  }
}
