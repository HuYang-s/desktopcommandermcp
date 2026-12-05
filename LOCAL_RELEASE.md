# Local fork release policy

This fork publishes GitHub releases from **native local builds**. GitHub Actions may run tests and release validation, but their build artifacts are not the source of published release assets.

## Release identity

- Build from one pinned commit on all target machines.
- Verify the source commit and tree hash before building.
- Build MCPB packages on macOS, Windows, and Linux separately. Native dependencies must be resolved on their target OS.
- Build the Tauri Manager on macOS and Windows using the native toolchain. Linux remains a headless Worker deployment.
- Keep one product release version across the Worker (`package.json`, `server.json`, `src/version.ts`) and native Manager (`desktop-commander-manager/package.json`, `package-lock.json`, Tauri config, Cargo.toml, and Cargo.lock). Run `node scripts/sync-version.js` after a version bump, then `npm run validate:release-version`. The Manager UI reports its own version, the Worker build version, Git commit, and build timestamp; tunnel diagnostics compare the actual MCP-reported Worker version with the checked-out release version.

Use a fork-specific tag:

```text
fork-v<package-version>-<12-character-source-commit>
```

Example: `fork-v0.3.4-910bcdb287f2`.

The `fork-v` prefix deliberately avoids the upstream-only `.github/workflows/release.yml` tag triggers. Do not use `v*` or `test-v*` for fork-local releases.

## Native build and validation

Run on each target machine from the pinned source checkout:

```bash
npm ci
npm run validate:release-version
npm run build
npm run verify:npm-package
npm run test:ci
npm audit --omit=dev --audit-level=low
npm run build:mcpb
node scripts/audit-release-bundle.cjs
node scripts/verify-release-bundle.mjs
```

On macOS and Linux, run the test suite with `UV_THREADPOOL_SIZE` unset so the thread-pool bootstrap regression test can observe the platform default:

```bash
env -u UV_THREADPOOL_SIZE npm run test:ci
```

For the native Manager:

**macOS**

```bash
cd desktop-commander-manager
npm ci
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --bundles app,dmg --ci -- --locked
```

**Windows x64**

Run from a Visual Studio x64 Developer Command Prompt with the MSVC Rust target installed:

```powershell
cd desktop-commander-manager
npm ci
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --target x86_64-pc-windows-msvc --bundles nsis --ci -- --locked
```

For Linux, package the headless Worker with the matching `deploy/linux` scripts and tunnel-client binary. Never include a user's tunnel profile, private key, or local configuration in a release archive.

## Publish only local artifacts

Create the GitHub release from a machine that has authenticated `gh` access. Attach the locally built MCPB packages, Manager installers, Linux headless archive, release manifest, notes, and SHA-256 checksums:

```bash
COMMIT="$(git rev-parse HEAD)"
gh release create "$TAG" ./artifacts/* \
  --repo HuYang-s/desktopcommandermcp \
  --target "$COMMIT" \
  --title "Desktop Commander <version> (local build <commit>)" \
  --notes-file RELEASE-NOTES.md
```

If the tag already has a release, upload the newly built local assets with `gh release upload "$TAG" ./artifacts/* --clobber`.

Do not use GitHub Actions artifacts as release payloads. Do not run the upstream npm or MCP Registry publisher from this fork. The upstream publisher remains owned by the upstream maintainers.

## Safe installation

- Record SHA-256 hashes of the current Worker config, Manager profiles/settings, and platform credential references before updating.
- Back up the installed Worker code and dependencies.
- Keep the existing Worker installation path so Manager profiles and systemd unit references remain valid.
- Replace only the application payload (`dist`, production `node_modules`, package metadata, and reviewed deployment scripts).
- Preserve Manager profiles, settings, tunnel IDs, Keychain entries, Windows Credential Manager entries, Linux key files, service definitions, and user logs.
- Restart the Manager or systemd Worker only after the replacement is staged.
- Verify the running source/version, MCP tool discovery, remote tunnel health, actual cloud-side MCP tool calls, and configuration hashes after restart. A healthy local tunnel process or successful local STDIO test is not proof of a successful remote call.
