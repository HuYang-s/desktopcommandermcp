# Browser-based AI connectors (preview)

This service is separate from the existing OpenAI tunnel and local stdio worker. It uses the existing MCP SDK for Streamable HTTP and OAuth server handlers, with a single-user authorization provider, restricted workspace tools, and a loopback-only listener. Do not expose the unrestricted local Desktop Commander worker.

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

Tailscale Serve alone is private and will not work for vendor cloud access. Funnel can publish a loopback port over HTTPS if the account and node policy permit it. Verify existing Serve/Funnel rules first; do not replace an existing service. Only after the local gateway and isolation checks succeed, enable Funnel for the dedicated test endpoint through the Tailscale account as needed. Use the exact node DNS hostname as DC_WEB_PUBLIC_ORIGIN, and the default HTTPS 443 port. Follow official instructions: https://tailscale.com/docs/features/tailscale-funnel . On this Mac the Funnel capability was not enabled at inspection time; no policy or public exposure has been changed.

## Current features and limitations

- OAuth discovery (protected resource and authorization server), DCR with redirect allowlist, authorization code with S256 PKCE, local one-time pairing (10 minutes), one-use authorization codes (2 minutes), access tokens (15 minutes), bounded refresh grants (7 days), client and resource binding, grant-wide revocation, request limits and minimal event audit.
- Access and refresh tokens stored hashed in memory; registrations and grants are volatile and disappear when the service exits. This is an intentionally limited single-user preview, not a production authorization server. For persistent sessions, use a separately reviewed persistent OAuth provider, OS-protected secrets, recovery, and key rotation.
- Public HTTP tool set is read-only: list_workspace_directory and read_workspace_text. No shell, system file access, write, config changes or device selection. Filename checks and realpath restrictions are not a complete sandbox against malicious concurrent filesystem changes. Use a separate restricted OS account/container before exposing actual sensitive data.
- Endpoint accepts exact Gemini and Claude web origins only on protocol endpoints, with explicit CORS preflight and exposed authentication headers. Unrelated origins are rejected. The OAuth form checks same-origin consent. DCR supports client_secret_post and none via the installed SDK; client_secret_basic and published client-ID metadata documents are not implemented. Test platform compatibility with real accounts.
- Audit events contain only time, action name and registered client ID; not request paths or contents, tokens, pairing codes or authorization codes.
- No external reverse proxy, public DNS, provider account link, or automatic startup is provisioned by this code. Do not treat local protocol tests as real provider validation.
- Stop the gateway to immediately invalidate in-memory grants, and disable the specific public edge rule when no longer needed.

## Regression tests

From the project root:

    node test/test-multi-client.mjs
    node test/test-web-gateway.mjs

The second test exercises both provider callback formats, anonymous rejection, metadata, DCR, consent, cross-origin denial, invalid PKCE, code replay, tool invocation, path isolation, cross-client token use and grant revocation against a loopback fixture. It does not access any provider account or production workspace.

Official docs:
- https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
- https://developers.google.com/connected-apps/mcp/oauth
- https://developers.google.com/connected-apps/mcp/dev-mode/usage
