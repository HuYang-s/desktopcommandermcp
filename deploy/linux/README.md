# Linux deployment (x86-64 and ARM64)
The MCP worker runs headlessly on Linux, including WSL2 and servers, without a GUI. Use a dedicated tunnel for each device. Do not reuse the same live tunnel ID on a different machine.

Requirements: Node.js 22.12+ (native Linux binary), Bash, curl, unzip or Python 3, SHA-256 tools; a glibc Linux distribution. For source builds use npm and Git. For PDF rendering, install a compatible Chrome/Chromium or set the operator-owned environment variable DC_CHROME_EXECUTABLE to its absolute executable path. This is not a per-tool argument. On a new host install these dependencies using the distribution's documented package-management process.

## Source installation
From the project root:
```bash
npm ci
npm run build
bash deploy/linux/install-tunnel-client.sh
```
The installer pins official tunnel-client v0.0.21 and verifies the published archive SHA-256 for each architecture before extraction. It does not overwrite an existing installation.

## Release installation
Unpack the Linux MCPB archive (ZIP format) into a new directory, then unpack the matching deployment archive there. Preserve executable bits on binaries. Alternatively build from the exact Git tag above. Run the official tunnel installer from the worker root.

## Private tunnel
Create a separate tunnel and runtime API key using the official OpenAI tunnel management UI. Save the key via stdin, not the command line:
```bash
read -rsp 'Runtime API key: ' DC_RUNTIME_KEY; printf '\n'
printf '%s\n' "$DC_RUNTIME_KEY" | node deploy/linux/linux-tunnel.mjs save tunnel_REPLACE_ME
unset DC_RUNTIME_KEY
node deploy/linux/linux-tunnel.mjs status tunnel_REPLACE_ME
node deploy/linux/linux-tunnel.mjs validate tunnel_REPLACE_ME
node deploy/linux/linux-tunnel.mjs start tunnel_REPLACE_ME
```
Linux's headless store is an owner-only file, not an encrypted keyring: directory mode 0700, credential file mode 0600 under XDG_CONFIG_HOME (default ~/.config). Use disk encryption and restrict the account; do not share this directory. The key is not placed in profile JSON, command arguments or worker environment. The launcher rejects insecure files and symlinks. Remove it with the delete action. For unattended servers, use a dedicated unprivileged user and a user service (below).

In another terminal:
```bash
node deploy/check-tunnel-health.mjs --list
node deploy/check-tunnel-health.mjs --expected-server desktop-commander --max-poll-age 120
```
For a strict inventory test add --exact-tools once the live tunnel has observed tools/list. A missing inventory is reported as unverified, never passed.

Optional systemd user service: create ~/.config/systemd/user/desktop-commander-tunnel.service with absolute paths appropriate for your account:
```ini
[Unit]
Description=Desktop Commander private Linux MCP tunnel
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/absolute/worker/root
ExecStart=/absolute/node /absolute/worker/root/deploy/linux/linux-tunnel.mjs start tunnel_REPLACE_ME
Restart=on-failure
RestartSec=5
TimeoutStopSec=30

[Install]
WantedBy=default.target
```
Use systemctl --user daemon-reload and systemctl --user enable --now desktop-commander-tunnel.service on hosts with a functioning user systemd instance. WSL and minimal containers may lack a user systemd session; run in the foreground there. No public inbound port is required; use the private tunnel and authorized connector.

## Validation
```bash
node test/test-linux-deploy.js
node deploy/windows/cross-platform-tunnel-test.mjs "$PWD/deploy/linux/tunnel-client/tunnel-client" linux-tunnel-results.json
```
The latter uses the official local proxy, not a real cloud credential. A real ChatGPT connector requires its own authorized tunnel registration. Linux GUI Manager packaging is separate from headless support.
