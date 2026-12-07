export function parsePollAge(metrics, now = Math.floor(Date.now() / 1000)) {
  const entries = [...metrics.matchAll(/^commands_poll_last_successful_timestamp_seconds(?:\{[^\r\n]*\})?\s+([0-9.eE+\-]+)\s*$/gm)];
  if (entries.length !== 1) return null;
  const value = Number(entries[0][1]);
  if (!Number.isFinite(value) || value <= 0 || value > now + 5) return null;
  return Math.max(0, Math.floor(now - value));
}

// Loopback only, no credentials, bounded wall time and metrics body.
export async function checkTransport(port, maxAge = 120) {
  async function probe(endpoint, body = false) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + endpoint, { signal: AbortSignal.timeout(2500), redirect: 'error' });
      if (!response.ok || !body) { await response.body?.cancel(); return { ok: response.ok, text: '' }; }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > 1024 * 1024) throw new Error('metrics too large');
        chunks.push(chunk);
      }
      return { ok: true, text: Buffer.concat(chunks).toString('utf8') };
    } catch { return { ok: false, text: '' }; }
  }
  const [live, ready, metrics] = await Promise.all([probe('/healthz'), probe('/readyz'), probe('/metrics', true)]);
  const age = metrics.ok ? parsePollAge(metrics.text) : null;
  const failures = [];
  if (!live.ok) failures.push('liveness_failed');
  if (!ready.ok) failures.push('readiness_failed');
  if (!metrics.ok) failures.push('metrics_unavailable');
  else if (age === null) failures.push('poll_timestamp_unverified');
  else if (age > maxAge) failures.push('poll_stale');
  return { live: live.ok, ready: ready.ok, poll_age_seconds: age, poll_fresh: age !== null && age <= maxAge, ok: failures.length === 0, failures };
}
