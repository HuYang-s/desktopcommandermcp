# Remote transport architecture and authority

This document defines the supported connection paths for the HuYang-s Desktop Commander fork. A transport being present in the repository does not make it a fallback for another transport.

## Route ownership

| Client / use case | Primary route | Execution authority | Notes |
|---|---|---|---|
| ChatGPT remote MCP | OpenAI Secure MCP Tunnel Client -> local MCP Worker | Full Worker tool inventory, subject to the OS account and Worker policy | Primary remote route for ChatGPT. The Manager supervises the tunnel and Worker lifecycle; it is not in the tool-call data path. |
| Claude Code, Gemini CLI, Claude Desktop on the same machine | Local MCP STDIO -> local MCP Worker | Full Worker tool inventory, subject to the OS account and Worker policy | Primary local route. Uses the generated absolute Node/Worker paths. |
| Claude Web / Gemini Web | OAuth Web Gateway -> allowlisted workspace/device APIs | Restricted tools only; local approval for mutations | Not the full Worker, not arbitrary shell, and not a fallback for Secure MCP Tunnel. Requires separately configured HTTPS/OAuth/provider accounts. |
| Optional private Remote Device feature | Supabase Realtime Broadcast -> RemoteChannel -> device tool dispatcher | Only the separately enabled Remote Device tool surface | A separate compatibility/optional transport. It is not automatic high availability or failover for Secure MCP Tunnel. |
| MQTT | MQTT/TLS shadow doorbell and result observation | No tool-execution authority | `RemoteChannel.onMqttDoorbell` intentionally does not dispatch tool calls. MQTT must not be described or configured as an execution fallback. |
| Tailscale | Private network reachability for the private receiver/workspace components | Network access only; application authorization remains separate | Tailscale is not an MCP protocol or a general unrestricted remote shell. |

## Failure and failover policy

There is no automatic cross-transport failover. If the ChatGPT Secure MCP Tunnel is unhealthy, the Manager must report the failure and attempt only the configured tunnel process recovery. It must not silently redirect a call through Supabase Realtime, MQTT, Tailscale, or the Web Gateway. Those paths have different authorization and tool scopes.

Local STDIO remains available only when a local AI client explicitly connects to it. Web Gateway calls remain restricted to their OAuth grant and allowlist. The optional Supabase Remote Device path remains independently enabled/disabled and must not inherit Secure Tunnel credentials.

## Health versus end-to-end acceptance

The following are distinct levels of evidence:

1. **Process liveness:** the tunnel-client process exists and its local `healthz` endpoint responds.
2. **Transport readiness:** `readyz` succeeds and the control-plane poll timestamp is fresh.
3. **MCP identity/version:** `/health/mcp` reports `desktop-commander` and the Worker version equals the version in the checked-out `package.json`.
4. **Tool inventory:** `tools_list.complete` is true, the expected count is 25, and exact tool names match the Worker release.
5. **Real remote invocation:** an actual cloud-side MCP client performs `initialize`, `tools/list`, and `tools/call` through the Secure MCP Tunnel. At minimum, verify a safe file read, a reversible test-file write/readback/delete, a bounded process command, a long-running process session, and a structured error. Record request outcome and latency. A local STDIO test or local health probe is not evidence for this level.

The Manager's tunnel diagnostic must fail closed on a reported Worker version mismatch, unreported Worker version, incomplete tool inventory, stale control-plane poll, or wrong MCP server identity. A missing tool inventory is not to be treated as a healthy remote connection.

## Task cancellation contract

MCP request cancellation is propagated through the SDK request `AbortSignal` to the tool dispatcher. Managed reads receive a child signal; their filesystem/network I/O must honor it where supported. A deadline or client cancellation aborts the underlying operation, not only the caller's wait. The read-budget slot remains occupied until the underlying promise actually settles, preventing abandoned work from being hidden as free capacity.

For process tools:

- Cancelling `start_process` while its initial wait is active terminates the spawned process tree and confirms whether termination succeeded.
- Cancelling `read_process_output` or the response wait in `interact_with_process` stops only that wait; it does not silently terminate an established interactive session. Use `force_terminate` to stop that session.
- CPU-bound parsers that do not support interruption may finish after an abort signal. They remain accounted for until they settle; the caller receives an explicit cancellation/deadline result.

## Security boundaries

The Worker runs with the privileges of the account that launched it. It is not a sandbox. Root/Administrator mode must remain an explicit, per-profile authorization decision. OAuth Gateway allowlists, local approval, and Tailscale ACLs are separate controls; none should be treated as a substitute for OS-level isolation.
