import { expect, test } from 'bun:test';
import { type InnerReadPorts, readInnerAgents } from '../../../daemon/lib/harness/inner-agents.ts';

/**
 * A member with MANY large agent files (cap: 200 files, the last 256 KiB of each is all that is ever read). The money look runs every 15 seconds
 * for every member, so a look must stay far under a second: the first look reads each file's end once, every later look reads only what grew, and
 * a look for a membership stops at the first newer file. The time is printed (the middle of five looks).
 */
const line = JSON.stringify({
  type: 'assistant',
  timestamp: '2026-12-24T20:00:00.000Z',
  message: { usage: { input_tokens: 1 } },
});
const tailText = `${line}\n`.repeat(2_500);
const files = Object.fromEntries(Array.from({ length: 200 }, (_, n) => [`agent-${String(n)}.jsonl`, tailText]));
const io: InnerReadPorts = {
  list: async () => Object.keys(files),
  size: async name => files[name]?.length,
  tail: async name => (files[name] ?? '').slice(-256 * 1024),
  nowMs: () => 0,
};

test('a look at 200 large agent files stays fast, first look and later looks', async () => {
  const memo = new Map();
  const timings: number[] = [];
  for (let look = 0; look < 5; look += 1) {
    const started = performance.now();
    await readInnerAgents(io, memo);
    timings.push(performance.now() - started);
  }
  console.log(
    `inner agents: first look ${timings[0]?.toFixed(1)} ms, later looks ${timings
      .slice(1)
      .map(t => t.toFixed(1))
      .join(' / ')} ms`,
  );
  expect(timings[0]).toBeLessThan(1_000);
  expect(timings.slice(1).sort((a, b) => a - b)[1]).toBeLessThan(100);
});
