import { expect, test } from 'bun:test';
import { ProbeInbox, ProbeInput } from '../../daemon/features/screens/stream.ts';

/** Measure the daemon parser separately from socket coalescing: the producer hands it literal one-byte pieces. */
for (const sse of [false, true])
  test(`a 2 MiB ${sse ? 'SSE' : 'stdio'} page in one-byte pieces keeps each input step below 20 ms`, async () => {
    const inbox = new ProbeInbox(() => Bun.sleep(1));
    inbox.expect(1);
    const input = new ProbeInput(sse, () => Bun.sleep(1));
    const raw = `${JSON.stringify({ id: 1, result: { html: 'x'.repeat(2 * 1024 * 1024) } })}\n`;
    const text = sse ? `data: ${raw}\n` : raw;
    let maxStep = 0;
    let maxGap = 0;
    let ticks = 0;
    let last = performance.now();
    const pulse = setInterval(() => {
      ticks++;
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
    }, 1);
    try {
      for (const byte of text) {
        const at = performance.now();
        const work = input.feed(byte, async data => inbox.receive(data));
        maxStep = Math.max(maxStep, performance.now() - at);
        await work;
      }
      expect(inbox.answer(1)?.html).toBe('x'.repeat(2 * 1024 * 1024));
      console.log(
        JSON.stringify({
          probe: sse ? 'one-byte-2MiB-SSE' : 'one-byte-2MiB-stdio',
          maxStepMs: maxStep,
          maxTimerGapMs: maxGap,
        }),
      );
      expect(maxStep).toBeLessThan(20);
      expect(ticks).toBeGreaterThan(0);
      expect(maxGap).toBeLessThan(20);
    } finally {
      clearInterval(pulse);
    }
  }, 60_000);

test('a 100,000-notice flood is stopped while yielding between messages', async () => {
  const input = new ProbeInput(false, () => Bun.sleep(1));
  const inbox = new ProbeInbox(() => Bun.sleep(1));
  inbox.expect(1);
  const offered = '{"jsonrpc":"2.0","method":"notifications/progress"}\n'.repeat(100_000);
  let maxGap = 0;
  let ticks = 0;
  let last = performance.now();
  const pulse = setInterval(() => {
    ticks++;
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
  }, 1);
  try {
    await expect(input.feed(offered, async data => inbox.receive(data))).rejects.toThrow('too many unrelated');
    maxGap = Math.max(maxGap, performance.now() - last);
    console.log(JSON.stringify({ probe: '100000-notice-flood', maxTimerGapMs: maxGap, ticks }));
    expect(maxGap).toBeLessThan(20);
  } finally {
    clearInterval(pulse);
  }
});
