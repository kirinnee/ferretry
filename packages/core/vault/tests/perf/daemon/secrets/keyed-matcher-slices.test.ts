import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { describeGaps, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';

/**
 * CORE-4 rounds 1b and 2: the file verdict and a large text are cooperative. They are cut by WORK (bytes scanned plus
 * the HMAC bytes a hit costs, weighted), not by size, and the event loop is handed back when a budget has passed, so the
 * longest single run on the main thread stays short whatever the content: random bytes, a file flooded with a key's
 * public prefix, or a self-similar value. The boundary correctness of the slicing is the unit test
 * `keyed-matcher-slices.test.ts`.
 */
describe('the file verdict never holds the main thread for long', () => {
  it('a 32 MiB file with no value in it: the longest single run is one slice, and the timer keeps ticking', async () => {
    const values = new Map<string, string>();
    for (let index = 0; index < 100; index++) values.set(`S${index}`, `fixture-secret-${index}-${'x'.repeat(24)}`);
    const matcher = await KeyedMatcher.build(values);
    const file = Buffer.alloc(32 * 1024 * 1024, 0x79);
    await matcher.holds(file); // warm the JIT: the first pass is never the steady state
    const { gaps, total, ticks, runs } = await gapsOfRepeated(async () => await matcher.holds(file));
    // Reported in the PR body (M). The synchronous scan of the same file was one ~280 ms run on this box.
    console.log(
      `32 MiB verdict: ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${ticks} timer ticks, ${runs} runs`,
    );
    expect(ticks).toBeGreaterThan(10);
    // Target <= ~16 ms; the bound leaves room for a loaded runner while staying far under the ~280 ms single run.
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 60_000);

  /** A value shaped like a real key: a public prefix every copy of which is an anchor hit, then random characters. */
  const apiKey = (): string => `sk-ant-api03-${randomBytes(72).toString('base64url').slice(0, 95)}`;

  it('a 32 MiB file of RANDOM bytes (not a constant): the gaps and total are reported', async () => {
    const values = new Map<string, string>();
    for (let index = 0; index < 100; index++)
      values.set(`S${index}`, `fixture-secret-${index}-${randomBytes(12).toString('hex')}`);
    const matcher = await KeyedMatcher.build(values);
    const file = randomBytes(32 * 1024 * 1024);
    await matcher.holds(file);
    const { gaps, total, ticks, runs } = await gapsOfRepeated(async () => await matcher.holds(file));
    console.log(
      `32 MiB random file: ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${ticks} ticks, ${runs} runs`,
    );
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 120_000);

  it("a 32 MiB file flooded with a key's public prefix (every copy is an anchor hit and an HMAC of the whole value)", async () => {
    const values = new Map<string, string>([['ANTHROPIC', apiKey()]]);
    for (let index = 0; index < 20; index++)
      values.set(`S${index}`, `other-${index}-${randomBytes(16).toString('hex')}`);
    const matcher = await KeyedMatcher.build(values);
    const flood = Buffer.alloc(32 * 1024 * 1024);
    for (let at = 0; at < flood.length; at += 12) flood.write('sk-ant-api03', at, 'latin1');
    const { gaps, total, ticks, runs } = await gapsOfRepeated(async () => await matcher.holds(flood));
    console.log(
      `32 MiB public-prefix flood: ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${ticks} ticks, ${runs} runs`,
    );
    expect(ticks).toBeGreaterThan(10);
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 300_000);

  it("a self-similar value (a x 4096) over a file of a's: every position is a hit of 4 KiB, and the thread still breathes", async () => {
    // Never present (the last character differs), so no hit ends the scan early: every position is an anchor hit and an HMAC.
    const matcher = await KeyedMatcher.build(new Map([['SELF', `${'a'.repeat(4095)}b`]]));
    const file = Buffer.alloc(256 * 1024, 0x61);
    const { gaps, total, ticks, runs } = await gapsOfRepeated(async () => await matcher.holds(file));
    console.log(
      `self-similar a x 4096 over 256 KiB: ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${ticks} ticks, ${runs} runs`,
    );
    expect(ticks).toBeGreaterThan(10);
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 300_000);

  it('a 4 MiB TEXT flooded with the prefix, through the async cover: the longest run is a budget, not the text', async () => {
    const source = { matcher: async () => await KeyedMatcher.build(new Map([['ANTHROPIC', apiKey()]])) };
    const text = 'sk-ant-api03'.repeat(Math.ceil((4 * 1024 * 1024) / 12)).slice(0, 4 * 1024 * 1024);
    const { gaps, total, runs } = await gapsOfRepeated(
      async () => await new VaultRedaction(source).read(async scope => await scope.linesAsync?.([text])),
    );
    console.log(
      `4 MiB text flood via linesAsync: ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${runs} runs`,
    );
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 120_000);

  it("a build of 256 x 16 KiB values (the vault's limits), one-line and two-line: it yields, so no run is long", async () => {
    const wide = (): string =>
      randomBytes(12 * 1024)
        .toString('base64')
        .slice(0, 16 * 1024);
    for (const [shape, make] of [
      ['one-line', wide],
      ['two-line', () => `${wide().slice(0, 8000)}\n${wide().slice(0, 8000)}\n`],
    ] as const) {
      const values = new Map<string, string>();
      for (let index = 0; index < 256; index++) values.set(`S${index}`, make());
      const { gaps, total, runs } = await gapsOfRepeated(async () => await KeyedMatcher.build(values));
      console.log(`build 256 x 16 KiB ${shape}: ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${runs} runs`);
      expect(holdProblems(gaps, 60)).toEqual([]);
    }
  }, 120_000);
});
