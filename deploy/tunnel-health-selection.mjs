// macOS pgrep -x may omit an executable launched from a long absolute path.
 // Parse the kernel process list, not argv, and match the executable basename.
export function macTunnelPids(output) {
  return [...new Set(output.split(/\r?\n/).flatMap(line => {
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (!match || match[2].split('/').at(-1) !== 'tunnel-client') return [];
    const pid = Number(match[1]);
    return Number.isSafeInteger(pid) && pid > 0 ? [pid] : [];
  }))];
}

// Select only an initialized, uniquely matching service from inspected listeners.
export function selectTunnelCandidate(candidates, expectedServer) {
  if (expectedServer !== undefined) {
    const matching = candidates.filter(item => item.mcp.initialized === true && item.mcp.server === expectedServer);
    if (matching.length === 1) return matching[0];
  }
  const detail = candidates.map(item => `PID ${item.pid}, port ${item.port}, MCP ${item.mcp.server ?? 'unknown'}`).join('; ');
  throw new Error(`Unable to select a unique loopback listener (${detail}). Specify --port and --pid.`);
}
