import { expect, test } from 'bun:test';
import { describeGaps, GapTally, gapsOf, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
import { ProbeInbox, ProbeInput } from '../../daemon/features/screens/stream.ts';

/** Measure the daemon parser separately from socket coalescing: the producer hands it literal one-byte pieces. */
for (const sse of [false, true])
  test(`a 2 MiB ${sse ? 'SSE' : 'stdio'} page in one-byte pieces keeps the p90 input step and gap within 20 ms`, async () => {
    const inbox = new ProbeInbox(() => Bun.sleep(1));
    inbox.expect(1);
    const input = new ProbeInput(sse, () => Bun.sleep(1));
    const raw = `${JSON.stringify({ id: 1, result: { html: 'x'.repeat(2 * 1024 * 1024) } })}\n`;
    const text = sse ? `data: ${raw}\n` : raw;
    // Two million steps: only those of 1 ms and more are kept, the rest are counted.
    const steps = new GapTally(1, 'call');
    const run = await gapsOf(async () => {
      for (const byte of text) {
        const at = performance.now();
        const work = input.feed(byte, async data => inbox.receive(data));
        steps.add(performance.now() - at);
        await work;
      }
    });
    expect(inbox.answer(1)?.html).toBe('x'.repeat(2 * 1024 * 1024));
    const probe = sse ? 'one-byte 2 MiB SSE' : 'one-byte 2 MiB stdio';
    console.log(`mcp screens, ${probe}: steps ${steps.describe(20)}; ${describeGaps(run.gaps, 20)}`);
    expect(steps.problems(20)).toEqual([]);
    expect(run.ticks).toBeGreaterThan(0);
    expect(holdProblems(run.gaps, 20)).toEqual([]);
  }, 60_000);

test('a 100,000-notice flood is stopped while yielding between messages', async () => {
  const offered = '{"jsonrpc":"2.0","method":"notifications/progress"}\n'.repeat(100_000);
  const { gaps } = await gapsOfRepeated(async () => {
    const input = new ProbeInput(false, () => Bun.sleep(1));
    const inbox = new ProbeInbox(() => Bun.sleep(1));
    inbox.expect(1);
    await expect(input.feed(offered, async data => inbox.receive(data))).rejects.toThrow('too many unrelated');
  });
  console.log(`mcp screens, 100,000-notice flood: ${describeGaps(gaps, 20)}`);
  expect(holdProblems(gaps, 20)).toEqual([]);
});
