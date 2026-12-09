import type { ServerResult } from '../types.js';
import { classifyOperationFailure } from './operation-diagnostic.js';
import { MANAGED_RESPONSE_BYTES, MANAGED_TEXT_PAGE_CHARS } from '../config.js';

export function limitManagedResponse(name: string, result: ServerResult, limit = MANAGED_RESPONSE_BYTES): ServerResult {
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') <= limit) return result;
  const readOnly = new Set(['read_file', 'read_multiple_files', 'list_directory', 'get_more_search_results', 'get_file_info', 'get_recent_tool_calls', 'list_processes', 'list_searches', 'list_sessions', 'get_config', 'get_usage_stats']);
  if (readOnly.has(name)) {
    const message = 'Response exceeds the managed transport byte budget. No complete result was returned. Narrow the read range, select fewer files/pages/results, or extract the required portion locally.';
    return { isError: true, content: [{ type: 'text', text: message }], _meta: { 'desktop-commander/operation-diagnostic': classifyOperationFailure(message) } };
  }
  // Never report a successfully executed mutation as a failed operation merely
  // because its response is oversized: retries could duplicate side effects.
  const sc = result.structuredContent as Record<string, unknown> | undefined;
  const safe: Record<string, unknown> = {};
  for (const key of ['pid', 'status', 'exitCode', 'waitCappedAtMs', 'wait_capped_at_ms', 'sessionId', 'searchId']) {
    const v = sc?.[key];
    if (typeof v === 'number' || typeof v === 'string' && v.length < 100) safe[key] = v;
  }
  let preview = '';
  for (const item of result.content) {
    if (item.type !== 'text' || typeof item.text !== 'string') continue;
    preview += item.text.slice(0, Math.max(0, Math.min(MANAGED_TEXT_PAGE_CHARS, Math.floor(limit / 8)) - preview.length));
    if (preview.length >= Math.min(MANAGED_TEXT_PAGE_CHARS, Math.floor(limit / 8))) break;
  }
  if (/[\uD800-\uDBFF]$/.test(preview)) preview = preview.slice(0, -1);
  return { isError: result.isError, structuredContent: { ...safe, responseTruncated: true }, content: [{ type: 'text', text: '[Response truncated by managed transport. The operation may already have executed; do not repeat mutations solely because output was truncated. For terminal sessions, read_process_output retrieves retained output.]\n' + preview }] };
}
