# Multiple AI clients (macOS / Windows)

ChatGPT continues to use the existing OpenAI tunnel. Other local MCP clients can connect directly to the same compiled worker via stdio. No OpenAI key is required for direct local MCP. The worker runs with the logged-in OS user's permissions; keep tool confirmation enabled and trust only clients you authorize.

## Transport roles and priority

The supported route ownership is documented in [remote-architecture.md](../../docs/remote-architecture.md). In short: **ChatGPT remote calls use the OpenAI Secure MCP Tunnel; local CLI/Desktop clients use STDIO; Claude/Gemini Web use the restricted OAuth Gateway.** These routes have different scopes and are not automatic failovers for one another.

The optional Supabase Realtime Remote Device channel is a separate compatibility path. MQTT is observation/shadow notification only: `RemoteChannel.onMqttDoorbell` intentionally does not dispatch tool calls. Tailscale provides private network reachability, not MCP execution authority. Never describe MQTT or Supabase as a transparent backup for a failed Secure MCP Tunnel.

A healthy process or fresh control-plane poll is not proof of remote MCP execution. Before declaring remote acceptance, verify MCP identity, matching Worker version, complete exact tool inventory, and an actual cloud-side `tools/call` through the configured tunnel.

## Direct local connection (full existing tool inventory)

Build the project first: npm ci && npm run build. From the project root:

    node deploy/multi-client/local-config.mjs

Merge the generated desktop-commander-local entry into the client's mcpServers object; do not overwrite unrelated settings. Absolute Node/worker paths are generated for the host. For Claude Desktop use the app's local MCP configuration. For Claude Code and Gemini CLI use their official mcp add commands:

    claude mcp add --scope user --transport stdio desktop-commander-local -- /absolute/node --import file:///absolute/dist/runtime/tunnel-worker-env.js /absolute/dist/index.js --offline-startup --managed-shutdown
    gemini mcp add --scope user --transport stdio desktop-commander-local -- /absolute/node --import file:///absolute/dist/runtime/tunnel-worker-env.js /absolute/dist/index.js --offline-startup --managed-shutdown

Replace example paths with generated values (quote each argument when needed). On Windows use the generated Windows executable path and file URL. Use mcp list to verify registration, and restart the relevant UI to refresh its tools. The original ChatGPT tunnel is not modified. Multiple local workers can share user config; do not simultaneously edit the same file or process from different clients.

## Experimental read-only HTTP workspace gateway

This is NOT the full Desktop Commander worker exposed over HTTP. It is an opt-in, loopback-only Streamable HTTP endpoint with separate random Bearer tokens, two read-only tools (list_workspace_directory and read_workspace_text), explicit directory selection, relative-path and symlink restrictions, size and concurrency caps. It denies terminal execution, writes and config mutation. Never select your home directory, drive root, or a folder containing private data. File filtering is defense in depth, not a security sandbox: use a dedicated non-sensitive fixture/workspace, preferably an OS-restricted account/container, and do not allow untrusted concurrent changes to the shared directory.

Set DC_SHARED_WORKSPACE to an absolute dedicated directory, DC_GATEWAY_TOKENS to a JSON object mapping provider labels to distinct random base64url secrets (generate with crypto.randomBytes(32).toString('base64url')), and optionally DC_GATEWAY_PORT (default 8766). Inject through a secure local secret mechanism; never commit tokens or put them into URLs.

    node deploy/multi-client/workspace-gateway.mjs

Connect an HTTP MCP client to http://127.0.0.1:8766/mcp with Authorization: Bearer <its token>. The stateless gateway does not share a terminal session or expose the full worker. No gateway is started automatically. Browser-origin requests are rejected. Do not port-forward it directly to the internet. This is a development foundation, not production remote access.

For Claude web custom connectors and Gemini custom apps, the provider's cloud must reach a trusted public HTTPS endpoint. Before deployment, provision an authenticated HTTPS edge, OS isolation, provider-compatible OAuth 2.1/PKCE and discovery, per-user grants/revocation and audit, and validate against the actual account. Gemini eligibility varies. None of that external deployment or account linking is performed by this prototype. The separate OAuth gateway now implements the local single-user authorization flow; see [WEB-CONNECTORS.md](WEB-CONNECTORS.md) for preview deployment instructions and limitations.

Official references:
- https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop
- https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
- https://google-gemini.github.io/gemini-cli/docs/tools/mcp-server.html
- https://developers.google.com/connected-apps/mcp/dev-mode
- https://developers.google.com/connected-apps/mcp/oauth

## Test

    node test/test-multi-client.mjs

Uses ephemeral fixture directories/tokens and loopback ports. SDK test clients simulate protocol calls; this is not a test of vendor web accounts.

### Connector regression suite (macOS / Windows)

Run `npm run test:connectors` after installing dependencies. This builds the
worker and runs the dedicated connector fixtures that the upstream .js-only
test runner does not discover. Browser and official tunnel-binary fixtures are
reported as not run unless explicitly enabled. For browser verification use
`npm run test:connectors -- --browser` (Puppeteer Chrome or set the absolute
`DC_BROWSER_EXECUTABLE` path). For the official client health probes use
`npm run test:connectors -- --tunnel /absolute/path/to/tunnel-client`.
Both options may be combined. Native diagnostics require macOS or Windows.
The dedicated GitHub Actions workflow runs the browser suite on both platforms;
official tunnel binary fixtures and real vendor accounts require separate
acceptance testing. Installed-app pagination returns at most 500 accessible
registrations and reports potentially capped inventories.

Web gateway request-completion audit records include an allowlisted method/tool,
HTTP status, elapsed milliseconds and a transport/RPC outcome classification.
They exclude tool arguments, file contents, tokens and request IDs. A successful
RPC is not evidence that an asynchronous job has completed; query its status.

### Full deployed connector acceptance

For an already configured dual-device gateway, `DC_SMOKE_FULL=1` adds
coverage for every one of the 23 exposed tools when all four capability
levels are enabled. Set the other documented smoke flags and a synthetic
PNG fixture on both devices. The runner checks the actual advertised tool
inventory against successful calls, reassembles binary chunks, validates
SHA256, tracks and cancels pending synthetic proposals, and revokes its
temporary grant. It does not approve mutations or take real screenshots.
Do not run while a real OAuth pairing is in progress; each run registers
a temporary client, so the bounded registration inventory still applies.

Gemini may report that its per-conversation tool budget is exhausted or
return a response without any tool call even while the app is linked.
Check the sanitized gateway completion events before diagnosing server
failure. A normal new conversation and a small, explicit single-tool
request can distinguish model behavior from service availability; never
try to bypass provider account or usage restrictions.

On Windows, stopping the existing WScript-based workspace scheduled task
may leave its detached Node listener running. For a controlled update,
check for queued/running jobs first, stop the dedicated task, verify the
listener PID belongs to the exact configured private-workspace-rpc.mjs
entry point, then stop only that residual PID if necessary. Back up the
changed runtime file, restart the dedicated task and confirm its listener,
then use an authenticated read-only tool to verify service recovery.
Never terminate unrelated Node or tunnel processes.

A native screen-capture failure now returns `capture_unavailable` instead
of a generic file-I/O failure. Verify the OS screen-recording permission and
an interactive display on the target device; a denied capture creates no
shared file. Never bypass OS permission prompts or expose private screens.
