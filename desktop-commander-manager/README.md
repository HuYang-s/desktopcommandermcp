# Desktop Commander Manager

Native Tauri 2 manager for the private Desktop Commander MCP tunnel on macOS and Windows.
The manager uses the existing project checkout, compiled Node.js worker and separately installed tunnel client. It does not bundle a tunnel client or credentials.

## Build

Install Node.js 22.12+ and a Rust toolchain supporting standard-library file locks (Rust 1.89+).
On Windows also install MSVC C++ Build Tools, a Windows SDK and WebView2.
From the repository root:

    npm ci
    npm run build
    cd desktop-commander-manager
    npm ci
    npm run tauri -- build --bundles app,dmg --ci -- --locked

For Windows use the MSVC environment and replace the last command with:

    npm run tauri -- build --target x86_64-pc-windows-msvc --bundles nsis --ci -- --locked

Run the native unit tests in src-tauri with cargo test --locked.
See ../deploy/mac/README.md and ../deploy/windows/README.md for tunnel setup and credentials.

## Behavior and known limitations

- Closing the main window hides it; explicit Quit stops manager-owned tunnels.
- macOS Keychain / Windows Credential Manager store runtime keys, not profile JSON.
- Windows manager-owned console helpers use CREATE_NO_WINDOW; their captured logs are retained.
- Single-instance locking occurs before GUI initialization.
- On the tested macOS 27.2.1 system, the system status item was registered but not rendered, including in a standalone Swift status-item fixture. The tray rendering issue remains open. Reopen the installed app from Applications or Spotlight to restore the window; this was tested.
- The manager is not a standalone OS service. Independent tunnel processes are not automatically adopted. On Windows a tested GUI upgrade preserved the independently running tunnel; a preceding managed reconnect attempt timed out.
- Locally built installers are not production-signed. Do not include live configuration, secrets, logs, or installer build directories in Git.

The Windows --resume-profile argument accepts a saved profile UUID for explicit startup. It must not be used while an independent tunnel for the same profile is already running.
