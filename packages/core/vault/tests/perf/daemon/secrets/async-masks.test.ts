import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { SecretRedactor } from '../../../../daemon/lib/secrets/redaction.ts';

/**
 * CORE-4b: a terminal capture (`cellsAsync`), a transcript or tool output (`textAsync`, `dataAsync`, `redact`,
 * `redactData`) is masked through the SAME keyed matcher as a file or a diff and is cut by WORK the same way, so the
 * longest single run on the main thread stays short whatever the content. Before this a 5,000-line capture full of a
 * key's public prefix held the thread 173-250 ms and a 1 MiB transcript 98-152 ms (M, CORE-4's declared gap).
 */
describe('a capture and a transcript never hold the main thread for long', () => {
  const timed = async (work: () => Promise<unknown>): Promise<{ maxGap: number; total: number; ticks: number }> => {
    let last = performance.now();
    let maxGap = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      ticks += 1;
    }, 1);
    const started = performance.now();
    last = started;
    await work();
    const total = performance.now() - started;
    maxGap = Math.max(maxGap, performance.now() - last);
    clearInterval(timer);
    return { maxGap, total, ticks };
  };

  /** A value shaped like a real key: a public prefix every copy of which is an anchor hit, then random characters. */
  const apiKey = (): string => `sk-ant-api03-${randomBytes(72).toString('base64url').slice(0, 95)}`;
  const source = (key: string) => ({ matcher: async () => await KeyedMatcher.build(new Map([['ANTHROPIC', key]])) });
  const flood = (size: number): string => 'sk-ant-api03'.repeat(Math.ceil(size / 12)).slice(0, size);
  const gridOf = (rows: number, columns: number, fill: (row: number) => string) => ({
    columns,
    rows: Array.from({ length: rows }, (_, row) => [...fill(row).slice(0, columns).padEnd(columns, ' ')]),
  });

  for (const kind of ['flood', 'plain', 'key'] as const)
    it(`a 5,000-line x 192-column capture (${kind}): max gap under 60 ms`, async () => {
      const key = apiKey();
      const redaction = new VaultRedaction(source(key));
      const grid = gridOf(5000, 192, row =>
        kind === 'flood' ? flood(192) : kind === 'key' ? `${key} line ${row}` : `plain output line ${row} with words`,
      );
      await redaction.read(async scope => await scope.cellsAsync?.({ ...grid, rows: grid.rows.slice(0, 20) })); // warm
      const { maxGap, total, ticks } = await timed(
        async () => await redaction.read(async scope => await scope.cellsAsync?.(grid)),
      );
      console.log(
        `5,000x192 capture ${kind}: max gap ${maxGap.toFixed(1)} ms, total ${total.toFixed(0)} ms, ${ticks} ticks`,
      );
      if (kind === 'flood') expect(ticks).toBeGreaterThan(10);
      expect(maxGap).toBeLessThan(60);
    }, 120_000);

  for (const kind of ['flood', 'plain', 'key'] as const)
    it(`a 1 MiB transcript text (${kind}) through textAsync: max gap under 60 ms`, async () => {
      const key = apiKey();
      const redaction = new VaultRedaction(source(key));
      const text =
        kind === 'flood'
          ? flood(1 << 20)
          : `${kind === 'key' ? key : 'ordinary words '} and more text `.repeat(1 << 15).slice(0, 1 << 20);
      await redaction.read(async scope => await scope.textAsync?.(text.slice(0, 4000))); // warm
      const { maxGap, total, ticks } = await timed(
        async () => await redaction.read(async scope => await scope.textAsync?.(text)),
      );
      console.log(`1 MiB text ${kind}: max gap ${maxGap.toFixed(1)} ms, total ${total.toFixed(0)} ms, ${ticks} ticks`);
      if (kind === 'flood') expect(ticks).toBeGreaterThan(5);
      expect(maxGap).toBeLessThan(60);
    }, 120_000);

  it('redact() and redactData() of a 1 MiB flood (the transcript scrub) and of a 20,000-string tree: max gap under 60 ms', async () => {
    const redactor = new SecretRedactor(source(apiKey()));
    const text = flood(1 << 20);
    await redactor.redact(text.slice(0, 4000));
    const one = await timed(async () => await redactor.redact(text));
    const tree = Array.from({ length: 20_000 }, (_, index) => ({ id: index, note: flood(200), tags: [flood(40)] }));
    const many = await timed(async () => await redactor.redactData(tree));
    console.log(
      `1 MiB redact: max gap ${one.maxGap.toFixed(1)} ms (${one.ticks} ticks); 20,000-string tree: max gap ${many.maxGap.toFixed(1)} ms (${many.ticks} ticks)`,
    );
    expect(one.ticks).toBeGreaterThan(5);
    expect(one.maxGap).toBeLessThan(60);
    expect(many.ticks).toBeGreaterThan(5);
    expect(many.maxGap).toBeLessThan(60);
  }, 120_000);
});
