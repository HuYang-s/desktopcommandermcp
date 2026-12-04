# Managed transport reliability

Managed workers (preloaded by tunnel-worker-env) use a 15-second process wait
ceiling and retain ordinary subprocesses for later polling. Text terminal
pages are bounded to 128 Ki UTF-16 code units; unusually long logical lines
are split into retained fragments. The 1 MiB JSON response budget rejects
oversized read responses with a narrowing hint and preserves mutation status.
The read gate admits four requests, returns a deadline response after 180 seconds,
and does not release an admission slot until the handler promise settles.
Cancellable I/O uses shorter deadlines; native parsers that ignore cancellation
may finish later. Batch reads admit up to three paths. URL deadlines include
the response body. UI-origin responses retain their existing behavior.

Discovery reports liveness, readiness, and control-plane poll age independently
of worker identity/tool inventory. A process that remains alive with stale polls
is degraded, not assumed healthy. Do not automatically kill live workers or
replay mutations on uncertain delivery: OS processes and side effects may
still be active. Existing managed exit recovery uses bounded backoff.

Deploy from a pinned snapshot, validate each target's native dependencies and
configuration, then restart only after active sessions have been drained.
Check the official tunnel client and provider network separately. A successful
unauthenticated HTTPS request is not end-to-end MCP acceptance.
