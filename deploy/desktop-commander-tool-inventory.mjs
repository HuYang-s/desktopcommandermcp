// Expected public MCP tool surface for Desktop Commander 0.3.4.
export const expectedToolNames = Object.freeze([
  'get_config', 'set_config_value', 'read_file', 'read_multiple_files',
  'write_file', 'write_pdf', 'create_directory', 'list_directory',
  'move_file', 'start_search', 'get_more_search_results', 'stop_search',
  'list_searches', 'get_file_info', 'edit_block', 'start_process',
  'read_process_output', 'interact_with_process', 'force_terminate',
  'list_sessions', 'list_processes', 'kill_process', 'get_usage_stats',
  'get_recent_tool_calls', 'give_feedback_to_desktop_commander',
]);

export function matchesToolInventory(names) {
  return Array.isArray(names) && names.length === expectedToolNames.length &&
    new Set(names).size === names.length && expectedToolNames.every(name => names.includes(name));
}
