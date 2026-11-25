// Select only an initialized, uniquely matching service from inspected listeners.
export function selectTunnelCandidate(candidates, expectedServer) {
  if (expectedServer !== undefined) {
    const matching = candidates.filter(item => item.mcp.initialized === true && item.mcp.server === expectedServer);
    if (matching.length === 1) return matching[0];
  }
  const detail = candidates.map(item => `PID ${item.pid}, port ${item.port}, MCP ${item.mcp.server ?? 'unknown'}`).join('; ');
  throw new Error(`Unable to select a unique loopback listener (${detail}). Specify --port and --pid.`);
}
