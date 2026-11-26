# Memory budgets and low-memory mode

Desktop Commander uses bounded caches rather than forcing a small V8 heap. The
stdio worker is independent of the native desktop manager and its WebView.

## Worker

- Office/PDF support is loaded on first use; a cold document call returns a
  retryable loading message. For document-heavy deployments, set
  `DC_PRELOAD_FILE_SUPPORT=1` before starting the worker to restore eager
  background warm-up.
- Remote-device dependencies load only for the remote command.
- Terminal output retains the most recent 16 Mi characters or 200,000 lines
  per session; active and completed groups each have a 32 Mi character and
  400,000 line budget. Older output is evicted with existing warnings.
- Ripgrep JSON lines above 16 Mi characters are skipped with file attribution.
  Search results have an estimated 8 MiB retained-result budget per session
  and 32 MiB across cached sessions. Exhausted searches explicitly report
  incomplete results; narrow the path or file pattern to continue.
- Tool history snapshots retain at most 4 KiB each of arguments and output.
  Oversized entries contain omission markers. History is not a result cache;
  actual tool responses are unchanged.
- Batch file reads process at most three files concurrently.

## Manager

- Hidden windows pause discovery and log refresh. Log rows are loaded only on
  the visible log page.
- Windows WebView2 uses its native low-memory target when hidden and restores
  the normal target when shown. Older WebView2 runtimes fail gracefully.
- A clean Windows dashboard hidden for 15 seconds is eligible to release its
  WebView. Editing profiles, credential input, unsaved settings, other pages,
  and active operations prevent release. The tray opens a new dashboard
  without restarting the backend supervisor or its tunnels.
- macOS retains its hidden window for reliable reopen on platforms where the
  system tray status item does not render.

## Reproduce

Build with `npm ci --ignore-scripts` then `npm run build`.
Run `node scripts/benchmark-idle-memory.mjs` to compare warm-up modes in
isolated test homes with real MCP stdio handshakes. Run
`node --expose-gc scripts/benchmark-terminal-memory.mjs` to measure
three concurrent 36 MiB output streams. Both report RSS and V8 heap separately.

The native debug manager supports `--memory-self-test`, which verifies
visibility, Windows WebView2 memory targets, idle release and restore.
Use a separate Tauri identifier when running this test alongside a production
manager. It does not start a real tunnel. Full deployment acceptance still
requires the actual transport and long-running workload checks.
