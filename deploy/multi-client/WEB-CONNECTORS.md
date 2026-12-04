# Browser-based AI connectors and private device status

This service is separate from the existing OpenAI tunnel and local stdio worker. It uses the existing MCP SDK for Streamable HTTP and OAuth server handlers, with a single-user authorization provider, restricted workspace tools, and a loopback-only public HTTP listener. An optional separate private Tailscale listener receives signed device telemetry. Do not expose the unrestricted local Desktop Commander worker.

This OAuth Gateway is a restricted, independently authorized route for web connectors; it is not a fallback for the OpenAI Secure MCP Tunnel and does not expose the full Worker. See [remote-architecture.md](../../docs/remote-architecture.md) for route priority, MQTT's observation-only role, and end-to-end acceptance requirements.

## Deployment checklist

1. Choose a dedicated **non-sensitive** workspace with no untrusted concurrent writers (start with a demo directory containing only a text fixture). Keep the private state directory outside both the workspace and repository, owned by the running account. On macOS set permission 0700; on Windows restrict ACLs to the owner and SYSTEM.
2. Install dependencies (`npm ci`). Configure an HTTPS reverse proxy on standard port 443 with a stable hostname. Forward **all paths** to the loopback listener; no redirects of OAuth POST endpoints, no URL rewriting, no access logging of OAuth queries/bodies/Authorization headers. Keep TLS verification enabled and do not expose internal ports.
3. Set `DC_WEB_PUBLIC_ORIGIN=https://your-host.example`, `DC_SHARED_WORKSPACE` (absolute directory), `DC_WEB_STATE_DIR` (absolute private directory), and optional `DC_WEB_PORT=8767`. Run `node deploy/multi-client/web-gateway.mjs`. The process listens on 127.0.0.1 only; HTTPS termination is the responsibility of the edge.
4. From a network **outside** your LAN verify `https://your-host.example/healthz` returns 200, `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource/mcp` return correct public URLs, and unauthenticated `/mcp` returns 401. Never enable an unauthenticated tool endpoint.
5. In a local terminal, with the same state directory, run `node deploy/multi-client/web-gateway.mjs pair` to generate an expiring, single-use pairing code. Enter it yourself in the authorization page. Do not send the code in chat, logs, or screenshots. Each platform requires a new code.

## Claude web

Open https://claude.ai/customize/connectors (or Customize → Connectors → Add custom connector). Enter the full HTTPS URL ending in /mcp; choose **Register automatically** (DCR) rather than published client identity. Complete the authorization page using your local pairing code. The allowed registered callback is https://claude.ai/api/mcp/auth_callback. Test listing the workspace and reading the fixture.

## Gemini web

Open https://gemini.google.com/devmode. Create a custom MCP app and enter the same HTTPS /mcp endpoint. Use dynamic registration, consent, and the Tool schemas inspector. The callback allowlist follows the Google documentation: oauth-redirect, oauth-redirect-sandbox and oauth-redirect-test on googleusercontent.com with /r/ or /a/ paths. Actual provider callback formats and account eligibility must be verified with a real account.

## HTTPS using an existing Tailscale account (optional)

Tailscale Serve alone is private and will not work for vendor cloud access. Funnel can publish a loopback port over HTTPS if the account and node policy permit it. Verify existing Serve/Funnel rules first; do not replace an existing service. Only after the local gateway and isolation checks succeed, enable Funnel for the dedicated test endpoint through the Tailscale account as needed. Use the exact node DNS hostname as DC_WEB_PUBLIC_ORIGIN, and the default HTTPS 443 port. Follow official instructions: https://tailscale.com/docs/features/tailscale-funnel . Do not expose the private device receiver port through Funnel.

## Current features and limitations

- OAuth discovery (protected resource and authorization server), DCR with redirect allowlist, authorization code with S256 PKCE, local one-time pairing (10 minutes), one-use authorization codes (2 minutes), access tokens (60 minutes), bounded refresh grants (7 days), client and resource binding, grant-wide revocation, request limits and minimal event audit.
- With the CLI private state directory, registrations and hashed access/refresh token records are persisted atomically using AES-256-GCM, bound to the resource URL, workspace real path and permission policy. The encryption key and ciphertext are separate files in the same OS-protected directory; this is not a Keychain/DPAPI-backed store. Pending consent requests and authorization codes are deliberately volatile. Refresh grants remain limited to seven days; changing workspace or permissions requires explicit reauthorization. This is a limited single-user authorization server, not a reviewed production identity provider.
- The default public HTTP tool set is read-only: list_workspace_directory and read_workspace_text, and when the private device receiver is configured, list_connected_devices and get_device_system_info. No shell, unrestricted system file access or configuration changes. An explicitly configured approved-workspace policy additionally offers five device workspace operations described below. Filename checks and realpath restrictions are not a complete sandbox against malicious concurrent filesystem changes. Use a separate restricted OS account/container before exposing actual sensitive data.
- Endpoint accepts exact Gemini and Claude web origins only on protocol endpoints, with explicit CORS preflight and exposed authentication headers. Unrelated origins are rejected. The OAuth form checks same-origin consent. DCR supports client_secret_post and none via the installed SDK; client_secret_basic and published client-ID metadata documents are not implemented. Test platform compatibility with real accounts.
- Audit events contain only time, action name and registered client ID; not request paths or contents, tokens, pairing codes or authorization codes.
- Deployment of the HTTPS edge and per-user startup tasks is separate from this code. Do not treat local protocol tests as real provider account validation.
- Stopping the gateway immediately stops tool access, but persisted grants survive a normal restart. Use OAuth revocation to invalidate a grant. Disable the specific Funnel route when no longer needed; do not reset unrelated Serve/Funnel rules.

## Private Mac / Windows device status

Configure a Tailscale-connected host and peer using their exact private IPv4 addresses (100.64.0.0/10), a randomly generated 32-byte base64url HMAC key, and a dedicated port (default 8769). Keep both JSON files in OS-protected private directories, outside the repository and shared workspace. The receiver configuration contains bind, expectedPeer, port and key. The Windows agent configuration contains url (http://PRIVATE_MAC_IP:8769/report), id ("windows"), workspace (absolute local fixture directory), and the same key. Never include either configuration in Git or share its contents in chat. Restrict Tailscale ACLs to the intended devices.

Set DC_DEVICE_RECEIVER_CONFIG to the private receiver JSON path before starting the Mac gateway. On Windows set DC_DEVICE_AGENT_CONFIG to the private agent JSON path and run node deploy/multi-client/device-status.mjs. Reports are fixed-schema, signed, source-address restricted, and replay checked. A successful report updates a single device's last-seen time; the UI/API considers it offline after 90 seconds without an accepted report. The agent sends every 25 seconds and cannot receive remote commands. Only CPU, architecture, OS release, memory, workspace-volume disk space, GPU names and Node version are reported. OS release is the runtime/kernel version, not necessarily the UI product version. GPU names may include virtual adapters; GPU VRAM is not measured.

For persistent operation, run the gateway under a user LaunchAgent on macOS (RunAtLoad, KeepAlive, explicit absolute Node and source paths, private logs), and run the Windows agent in a limited current-user logon scheduled task with a hidden WScript launcher. Use the OS service manager to inspect, stop, or restart only these dedicated services. No administrator or SYSTEM execution is needed. Mac must remain online for the public connector; a Windows agent may report offline during sleep or network loss. Do not forward port 8769 to the public edge. Local administrator provisioning is required.

To validate an installed gateway, the optional smoke-devices.mjs script uses DC_WEB_PUBLIC_ORIGIN, DC_SMOKE_URL (loopback only) and DC_WEB_STATE_DIR. It generates a synthetic test registration and one-time pairing code, checks both authenticated device summaries, and revokes its grant. Set DC_SMOKE_WORKSPACE=1 when the approved-workspace policy is enabled (nine tools and both workspaces). Run only during setup, not while the owner is pairing a real client.

## Approved device workspace operations

Configure an additional, independent 32-byte base64url HMAC key for the Windows workspace agent. The private agent JSON contains bind, expectedPeer, port (8770), key, workspace, approvalDirectory; the Mac router JSON contains url (http://PRIVATE_WINDOWS_IP:8770/workspace-rpc) and key. Store both with private OS permissions and restrict the Tailscale ACL. Never forward port 8770 to the public edge. Start the Windows service with DC_WORKSPACE_AGENT_CONFIG and node deploy/multi-client/private-workspace-rpc.mjs. The Mac gateway uses DC_WORKSPACE_REMOTE_CONFIG and DC_APPROVAL_DIR in addition to the device receiver configuration. Use separate dedicated workspace and approval directories, not the home directory or repository. Both approved workspace deployments must have distinct private authorization state for the expanded policy; reauthorize clients before enabling it. On any change of the remote workspace or scope, provision new authorization state rather than silently carrying grants over.

Five additional MCP tools are available: list_device_workspace, read_device_workspace_text (returns SHA256), search_device_workspace_text, request_device_text_write, and get_device_operation_status. Every tool uses an explicit mac/windows device identifier. Searches are bounded literal searches, not shell commands. Text writes accept only TXT/MD/CSV/TSV and at most 24 KiB; replacing a file requires its previously read SHA256. Requests expire in ten minutes and do not write anything until a local operator approves. No delete, arbitrary commands, software installation, remote GUI or unrestricted system paths are exposed. The write request queue is limited to 20 pending/200 retained records; cleanup of old records is opportunistic. Crash during approval can leave an uncertain outcome; do not automatically retry. Verify the file and status manually.

For local approval, set DC_SHARED_WORKSPACE and DC_APPROVAL_DIR on the selected target machine, then launch node deploy/multi-client/approval-ui.mjs. It opens a localhost-only browser panel with an ephemeral session, valid for 60 minutes. Review the exact text, file path, requester ID and hash before entering the request ID suffix to approve or selecting deny. Never share its local session URL or route the UI through Funnel. The CLI alternative is node deploy/multi-client/device-workspace.mjs list / inspect ID / approve ID / deny ID; mutation requires interactive confirmation. Approval state may contain proposed text in the private directory. Treat the locally stored state as sensitive; no untrusted concurrent writers are allowed in either shared workspace. Path and symlink checks are defense in depth, not a full OS sandbox. A local approval is independent of OAuth revocation; do not approve stale or unfamiliar requests.

## Advanced device operations (opt-in)

Set DC_ADVANCED_DEVICE_OPS=1 only after both private agents have been updated and their tests pass. Use a fresh private DC_WEB_STATE_DIR because the permission policy expands to process names, registered applications and live metrics. Old authorization state must not be silently migrated to the expanded policy. Reauthorize each provider. Preserve the prior configuration for rollback.

The four additional public tools are get_device_live_metrics, list_device_processes, list_device_installed_apps, and request_device_action. Metrics are live CPU sampling, OS free memory, workspace-volume disk capacity, macOS VM/compression/swap/pressure-free percentage and optional Windows NVIDIA telemetry via a fixed nvidia-smi query. Mac GPU live metrics are not supported. Process lists contain bounded names, PIDs, resident bytes and available CPU metrics; software lists are bounded registry/application-directory inventories. These omit command lines, environment variables, account names, product keys and install paths. Sampling uses fixed executable paths/arguments and timeouts, never model-provided shell commands.

The approved action operations are mkdir (one directory), copy (non-overwriting TXT/MD/CSV/TSV copy with source SHA256 verification) and diagnostic_report (fixed metrics/processes/apps report to a new .txt file). Each request expires and requires a local operator to approve on the target machine. The destination may not already exist. There is no arbitrary shell, process termination, package install/uninstall, screen capture, GUI automation, recursive delete or unrestricted filesystem access. Do not use a workspace with untrusted concurrent writers. Diagnostic reports can contain private system inventory; treat them as shared data only if intentionally approved.

Use DC_SMOKE_ADVANCED=1 and DC_SMOKE_WORKSPACE=1 for the 13-tool authenticated deployment smoke test. The test does not print tokens or process/app names and revokes its synthetic authorization. Do not run during real user pairing.

## Extended binary files and operation lifecycle

Set DC_EXTENDED_DEVICE_OPS=1 together with DC_ADVANCED_DEVICE_OPS=1 after updating and testing both private agents. Keep the existing advanced-mode private authorization directory. Existing 13-tool grants and refresh tokens remain valid and cannot access the five extended tools. In the OAuth consent form the optional extended-permission checkbox is unchecked by default; only newly issued grants explicitly approved with that checkbox receive the 18-tool inventory. This per-grant decision survives token refresh and restart. Disabling extended mode hides and rejects extended tools without changing the base grant. A browser client may need to re-add or refresh its connector to discover newly granted tools.

The extra tools are get_device_binary_info, read_device_binary_chunk, request_device_binary_copy, cancel_device_operation, and list_device_operation_history. Binary files are limited to PDF/PNG/JPEG/WebP/DOCX/XLSX/PPTX by filename extension, 8 MiB each; the chunk size is 24 KiB raw and each response is base64 with a SHA256 and nextOffset. File identity is verified for every chunk. This is raw transport, not document parsing, file download attachment support or direct cross-device transfer. Never place sensitive files in the dedicated shared directories. Binary copying is same-device, non-overwriting, same-extension and requires local approval.

An authenticated client can cancel its own pending request before it is claimed; cancellation cannot interrupt a mutation already executing. History returns up to 50 of the client's own retained outcomes, with metadata only. Local review binds approval to the exact inspected request digest. A full history does not block local review or resolution of existing requests. Approval state retention is opportunistic (24 hours). The extension does not implement arbitrary process execution, installation, deletion or screen control.

For the extended live smoke test use DC_SMOKE_EXTENDED=1 in addition to the advanced/workspace flags and DC_SMOKE_BINARY_FILE pointing to a newly created synthetic PNG with the same relative name on both devices. Do not run during user pairing. The test revokes its synthetic grant and cancels its copy requests.

## Managed jobs and local desktop actions (independent opt-in grants)

Enable DC_MANAGED_DEVICE_OPS=1 with advanced and extended mode after updating both agents. The optional OAuth checkbox enables the four managed tools, not an unrestricted shell. Existing grants keep their original permissions. Each task requires local approval, queues for up to 120 seconds after approval, runs one fixed diagnostic subprocess per device for at most 45 seconds (65 seconds for Windows system inventory), and limits stdout to 128 KiB. Windows system inventory retries its fixed read-only probe once only if the first 25-second deadline expires; malformed output and other errors are not retried. Tasks are performance_sample (five samples) and system_inventory. Cancellation can terminate the managed child; it is not general process management or a guarantee that all OS helper descendants have exited instantly. Recovery does not repeat interrupted work. Verify uncertain outcomes manually.

Cross-device text copies support TXT/MD/CSV/TSV up to 24 KiB, require source SHA256, and preserve the captured source bytes with provenance in the target's private approval record. Destination approval is mandatory and existing files are never overwritten. This is a captured snapshot, not synchronization. No cross-device binary upload is implemented.

Enable DC_DESKTOP_DEVICE_OPS=1 only with managed mode. The independent desktop checkbox permits requests to open the dedicated workspace, open Calculator, or capture the primary display to a new PNG. The latter additionally requires extended file permission. The local approval process invokes the OS command in the interactive user context; a successful launch request is not proof that a window is visible. A screenshot can contain private data and is published into the shared workspace immediately after explicit local approval; close sensitive windows first. Any authorized extended client can read that shared PNG. Screen recording permission on macOS and an interactive desktop on Windows are required; no permissions are bypassed. No arbitrary application arguments, arbitrary shell, mouse/keyboard injection, or software installation are exposed.

For the deployment smoke test set DC_SMOKE_MANAGED=1 and DC_SMOKE_DESKTOP=1 together with DC_SMOKE_EXTENDED=1, DC_SMOKE_ADVANCED=1 and DC_SMOKE_WORKSPACE=1. Optionally supply a synthetic binary fixture as described above. The test submits and cancels task/desktop/copy proposals, and does not capture the screen or approve real user requests.

## Local control center

The approval launcher opens the upgraded local control center (loopback-only, ephemeral bearer session, 15-minute lifetime). It shows pending, active, history and all retained operations, updates the task summary every three seconds when not reviewing a request, and supports explicit local cancellation. The local owner can cancel pending operations and queued or running managed tasks regardless of originating OAuth client. Cancellation requires the final eight characters of the operation ID. A running task reports cancel_requested until its actual terminal state is persisted. The local-only inventory and cancel endpoints are not registered as MCP tools or private RPC operations. They return metadata, not proposed file contents; detailed previews remain available through the approval endpoint.

Use the existing desktop approval shortcut. Close and reopen any already-running approval panel to load the new code. No gateway restart, OAuth reauthorization, or additional public listener is required for this upgrade.

## Local application/window inventory and task creation

The local control center now contains two additional panels. Application inventory is read on demand; macOS uses NSWorkspace/NSRunningApplication to enumerate regular applications, Windows uses visible MainWindowHandle entries and User32 for foreground requests. Neither reads window titles, document contents, accessibility trees, or screenshots. Selection IDs expire in 60 seconds, are single-use and are scoped to the current loopback session. Native activation revalidates PID and launch identity (and Windows window ownership/handle). The result is a request outcome, not confirmation of foreground placement; Windows foreground restrictions are respected. These routes are not available over public MCP or private RPC.

The local task panel creates performance_sample or system_inventory proposals with a simple new .txt filename. The local operator must still approve the proposal; normal managed worker limits and no-overwrite checks apply. This does not support arbitrary commands or custom executables. Reopen the existing desktop shortcut to load the updated UI, without restarting the public gateway.

## Browser client proposal compatibility

For request_device_managed_task, the report path is optional. Omitting it (or supplying null or an empty string) creates a unique relative .txt report filename. For request_device_desktop_action, omit path for opening the workspace or Calculator; null and empty strings are treated as omitted, and "." is accepted only for opening the configured workspace. Screen capture still requires a new relative .png path and extended permission. Unknown parameters, arbitrary paths and unlisted tasks remain rejected. The gateway returns fixed diagnostic error codes for these two proposal tools and logs only the classification, not submitted values or file contents. The live smoke test exercises omitted report paths and "." for workspace opening, then cancels its synthetic proposals. Existing OAuth grants are unchanged.

## Owner preauthorization: no per-operation confirmation

For unattended system inventory and performance sampling, the device owner can select a diagnostics-only policy (version 3). Open the local control center, enter the registered OAuth client ID under **预授权直接执行**, and choose **授权系统清单和性能采样 24 小时**. The same setting is available from the local CLI. In the existing device deployment environment, with `DC_SHARED_WORKSPACE` and `DC_APPROVAL_DIR` set, run locally:

    node deploy/multi-client/device-workspace.mjs authorize-diagnostics <registered-client-id>

Use the OAuth client ID from the local registration audit. The command creates a 24-hour policy for that single client and fails if a policy file already exists. The managed device feature and the client's managed grant must be enabled. Only `system_inventory` and `performance_sample` are preauthorized. Other proposals keep their existing approval flow. Diagnostics run as the service account. The local control center shows the two tasks and their expiry and can disable the policy. An older agent ignores version 3.

The device owner may configure a private direct-policy.json in each device's approval state directory (outside the workspace), containing version, actorHashes (SHA256 of explicitly selected OAuth client IDs) and expiresAt (milliseconds, at most seven days ahead). Version 1 permits fixed managed tasks, fixed app launches, new text files, directories, non-overwriting text/binary copies and fixed reports. Version 2 additionally permits SHA256-checked replacement of supported shared text files and primary screen capture into a new shared PNG. Only those existing operations are covered; no arbitrary shell, software installation, arbitrary file paths or unrestricted GUI control is added. OAuth authentication and existing per-grant capabilities still apply. A Gemini account login alone does not authenticate requests to this gateway.

The file is writable only by the local owner, not through MCP. The local control center shows the active policy and can disable it immediately for new submissions. Existing pending requests are never automatically replayed. Direct operations preserve normal validation, queue limits, audit state and cancellation; a successful launch request does not prove foreground placement. Rate limits are six per operation category per minute, with one screenshot per minute. The rate counters are in-memory per agent. A screenshot requires native screen access and an interactive session, may reveal sensitive information, and is published into the shared workspace readable by authorized extended clients. Direct execution does not bypass OS security prompts. On expiration or missing policy, operations fall back to local approval.

## OAuth continuity

New access tokens last up to 60 minutes (never beyond the refresh grant expiry), with the existing fixed seven-day refresh grant and stable refresh token. Already-issued tokens retain their original expiration. A missing Authorization header receives the discovery challenge; an invalid/expired bearer receives an explicit invalid_token challenge. Sanitized audit events distinguish refresh success/rejection and missing/rejected access credentials, without logging tokens; anonymous failure events are rate limited. Reconnecting a new OAuth client does not automatically inherit an older client's local preauthorization policy. A Gemini-side TOOL_AUTHORIZATION_STATUS_NOT_SET may require reconnecting the existing connector in Gemini; server changes cannot create a credential in the browser or provider account.

## Hardware telemetry and app pagination

On macOS, the fixed read-only IOAccelerator PerformanceStatistics query may expose device, renderer and tiler utilization plus driver-reported unified memory usage. These are driver statistics, not dedicated VRAM, temperature or power measurements; unavailable fields remain null, and unsupported systems may return an empty GPU list. Windows PowerShell diagnostic subprocesses explicitly emit UTF-8.

list_device_installed_apps retains its existing limit (1–100) and adds optional offset (0–500). Use nextOffset until null. observedTotal counts the deduplicated observed registry/application snapshot; sourceMayBeCapped signals the Windows 500-entry collection cap. Each page is freshly collected, not a frozen snapshot, so installation changes can shift page boundaries.

## Regression tests

From the project root:

    node test/test-multi-client.mjs
    node test/test-web-gateway.mjs
    node test/test-device-web-gateway.mjs
    node test/test-workspace-operations.mjs
    node test/test-approval-ui.mjs
    node test/test-device-operations.mjs
    node test/test-extended-device-operations.mjs
    node test/test-managed-device-operations.mjs
    node test/test-desktop-actions.mjs
    node test/test-local-control-center.mjs
    node test/test-local-windows.mjs
    node test/test-direct-policy.mjs
    # Optional real Chromium form regression:
    node test/test-web-gateway-browser.mjs

The second test exercises both provider callback formats, anonymous rejection, metadata, DCR, consent, cross-origin denial, invalid PKCE, code replay, tool invocation, path isolation, cross-client token use and grant revocation against a loopback fixture. It does not access any provider account or production workspace.

Official docs:
- https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
- https://developers.google.com/connected-apps/mcp/oauth
- https://developers.google.com/connected-apps/mcp/dev-mode/usage
