/**
 * H19 (build plan row H19): a tool call that goes through an MCP wrapper must not wait for the daemon. The wrapper is the real
 * program, started as a child by the Tail host's own spawner; THIS process plays the daemon and holds its main thread for 2 s
 * while a separate "ferret" process (the one that also plays the upstream server, so nothing it needs is held) keeps calling
 * through the wrapper. The claim: p95 of the calls made during the hold is within 50 ms of p95 when the daemon is idle.
 */
import { createHash } from 'node:crypto';
import { afterAll, describe, expect, test } from 'bun:test';
import { childWrapperSpawner } from '../../tail/adapters/wrapper-child.ts';

const CREDENTIAL = 'k'.repeat(43);
const HOLD_MS = 2_000;
const MIN_CALLS = 200;
const BUDGET_MS = 50;

/** The ferret and the upstream server in one process, driven by lines on its stdin; it answers with every call's start and length. */
const DRIVER = `
const upstream = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: async request => {
    await request.arrayBuffer();
    return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ok' }] } });
  },
});
process.stdout.write(JSON.stringify({ upstream: upstream.port }) + '\\n');
const call = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"echo"}}';
async function measure({ port, credential, durationMs, minCalls }) {
  const samples = [];
  let failed = 0;
  const begin = Date.now();
  while (samples.length < minCalls || Date.now() - begin < durationMs) {
    const started = Date.now();
    const at = performance.now();
    const answer = await fetch('http://127.0.0.1:' + port + '/w/' + credential, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: call,
    });
    await answer.text();
    if (!answer.ok) failed += 1;
    samples.push([started, performance.now() - at]);
  }
  process.stdout.write(JSON.stringify({ samples, failed }) + '\\n');
}
let pending = '';
for await (const chunk of Bun.stdin.stream()) {
  pending += new TextDecoder().decode(chunk, { stream: true });
  for (let end = pending.indexOf('\\n'); end >= 0; end = pending.indexOf('\\n')) {
    const line = pending.slice(0, end);
    pending = pending.slice(end + 1);
    await measure(JSON.parse(line));
  }
}
`;

interface Measured {
  readonly samples: ReadonlyArray<readonly [number, number]>;
  readonly failed: number;
}

const percentile = (values: readonly number[], share: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)] ?? Number.NaN;
};

const cleanup: Array<() => void> = [];
afterAll(() => {
  for (const stop of cleanup) stop();
});

async function lines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });
    for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
      onLine(pending.slice(0, end));
      pending = pending.slice(end + 1);
    }
  }
}

describe('H19: a tool call through the wrapper does not wait for the daemon', () => {
  test(`p95 with the daemon held ${String(HOLD_MS)} ms is within ${String(BUDGET_MS)} ms of p95 idle (N >= ${String(MIN_CALLS)} each)`, async () => {
    const driver = Bun.spawn([process.execPath, '-e', DRIVER], { stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' });
    cleanup.push(() => driver.kill());
    const answers: string[] = [];
    const waiting: Array<(line: string) => void> = [];
    void lines(driver.stdout, line => {
      const next = waiting.shift();
      if (next === undefined) answers.push(line);
      else next(line);
    });
    const nextLine = (): Promise<string> =>
      new Promise(resolve => {
        const early = answers.shift();
        if (early === undefined) waiting.push(resolve);
        else resolve(early);
      });
    const { upstream } = JSON.parse(await nextLine()) as { upstream: number };

    // The wrapper, as the Tail host starts it: configure, the port it says it listens on, the grants, `granted` (all of them were sent:
    // until then every call is answered 503), the token.
    const events: Array<{ type: string; port?: number }> = [];
    const wrapper = childWrapperSpawner(process.execPath).start(event => events.push(event));
    cleanup.push(() => wrapper.kill());
    const send = (command: object): boolean => wrapper.write(`${JSON.stringify(command)}\n`);
    send({ type: 'configure', upstream: `http://127.0.0.1:${String(upstream)}/mcp`, host: '127.0.0.1', port: 0 });
    for (let waited = 0; !events.some(event => event.type === 'ready'); waited += 25) {
      if (waited > 20_000) throw new Error('the wrapper did not say ready');
      await Bun.sleep(25);
    }
    const port = events.find(event => event.type === 'ready')?.port as number;
    send({ type: 'grant', digest: createHash('sha256').update(CREDENTIAL).digest('hex') });
    send({ type: 'granted' });
    send({ type: 'token', token: 'invented-h19-token' });

    const run = async (durationMs: number): Promise<Measured> => {
      const request = { port, credential: CREDENTIAL, durationMs, minCalls: MIN_CALLS };
      driver.stdin.write(`${JSON.stringify(request)}\n`);
      return JSON.parse(await nextLine()) as Measured;
    };

    await run(500); // warm-up: connections, JIT
    const idle = await run(HOLD_MS);

    const pending = run(HOLD_MS + 1_000);
    await Bun.sleep(200);
    const heldFrom = Date.now();
    // THE DAEMON'S MAIN THREAD, HELD: nothing in this process runs for HOLD_MS.
    while (Date.now() - heldFrom < HOLD_MS) {
      /* held */
    }
    const heldTo = Date.now();
    const held = await pending;

    const during = held.samples.filter(([started]) => started >= heldFrom && started <= heldTo).map(([, ms]) => ms);
    const idleMs = idle.samples.map(([, ms]) => ms);
    const idleP95 = percentile(idleMs, 0.95);
    const heldP95 = percentile(during, 0.95);
    console.log(
      `H19 idle:  n=${String(idleMs.length)} p50=${percentile(idleMs, 0.5).toFixed(2)} ms p95=${idleP95.toFixed(2)} ms max=${Math.max(...idleMs).toFixed(2)} ms failed=${String(idle.failed)}`,
    );
    console.log(
      `H19 held:  n=${String(during.length)} p50=${percentile(during, 0.5).toFixed(2)} ms p95=${heldP95.toFixed(2)} ms max=${Math.max(...during).toFixed(2)} ms failed=${String(held.failed)} (daemon main thread held ${String(heldTo - heldFrom)} ms)`,
    );
    console.log(`H19 delta: ${(heldP95 - idleP95).toFixed(2)} ms (budget +${String(BUDGET_MS)} ms)`);

    expect(idle.failed + held.failed).toBe(0);
    expect(idleMs.length).toBeGreaterThanOrEqual(MIN_CALLS);
    expect(during.length).toBeGreaterThanOrEqual(MIN_CALLS);
    expect(heldP95 - idleP95).toBeLessThan(BUDGET_MS);
  }, 60_000);
});
