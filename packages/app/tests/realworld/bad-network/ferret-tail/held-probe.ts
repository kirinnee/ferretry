/**
 * The child process of row H19: every 100 ms it starts a request for the daemon's `/v1/health` (it does NOT wait for the
 * last one) for `argv[2]` ms, and prints each answer's latency (ms) as a JSON array. Requests overlap on purpose: a client that
 * waited would be stalled once per pause and the pause would hide below the 95th percentile. It is a SEPARATE process because
 * the daemon runs in the rig's process, and a client in that same process would be held by the very pause it is trying to see.
 * The token comes from the environment, never argv.
 */
const [url, forMs] = [process.argv[2] ?? '', Number(process.argv[3] ?? '5000')];
const token = process.env.FY_PROBE_TOKEN ?? '';
const latencies: number[] = [];
const pending: Promise<void>[] = [];
const end = performance.now() + forMs;
while (performance.now() < end) {
  const started = performance.now();
  pending.push(
    fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${token}` } })
      .then(answer => answer.arrayBuffer())
      .then(() => void latencies.push(performance.now() - started))
      .catch(() => void latencies.push(performance.now() - started + 10_000)),
  );
  await Bun.sleep(100);
}
await Promise.all(pending);
process.stdout.write(JSON.stringify(latencies));
