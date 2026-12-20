import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { SecretRedactor } from '../../../../daemon/lib/secrets/redaction.ts';
import { describeGaps, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';

/**
 * CORE-4b: a terminal capture (`cellsAsync`), a transcript or tool output (`textAsync`, `dataAsync`, `redact`,
 * `redactData`) is masked through the SAME keyed matcher as a file or a diff and is cut by WORK the same way, so the
 * longest single run on the main thread stays short whatever the content. Before this a 5,000-line capture full of a
 * key's public prefix held the thread 173-250 ms and a 1 MiB transcript 98-152 ms (M, CORE-4's declared gap).
 */
describe('a capture and a transcript never hold the main thread for long', () => {
  /** A value shaped like a real key: a public prefix every copy of which is an anchor hit, then random characters. */
  const apiKey = (): string => `sk-ant-api03-${randomBytes(72).toString('base64url').slice(0, 95)}`;
  const source = (key: string) => ({ matcher: async () => await KeyedMatcher.build(new Map([['ANTHROPIC', key]])) });
  const flood = (size: number): string => 'sk-ant-api03'.repeat(Math.ceil(size / 12)).slice(0, size);
  const gridOf = (rows: number, columns: number, fill: (row: number) => string) => ({
    columns,
    rows: Array.from({ length: rows }, (_, row) => [...fill(row).slice(0, columns).padEnd(columns, ' ')]),
  });

  for (const kind of ['flood', 'plain', 'key'] as const)
    it(`a 5,000-line x 192-column capture (${kind}): p90 gap under 60 ms`, async () => {
      const key = apiKey();
      const redaction = new VaultRedaction(source(key));
      const grid = gridOf(5000, 192, row =>
        kind === 'flood' ? flood(192) : kind === 'key' ? `${key} line ${row}` : `plain output line ${row} with words`,
      );
      await redaction.read(async scope => await scope.cellsAsync?.({ ...grid, rows: grid.rows.slice(0, 20) })); // warm
      const { gaps, total, ticks, runs } = await gapsOfRepeated(
        async () => await redaction.read(async scope => await scope.cellsAsync?.(grid)),
      );
      console.log(
        `5,000x192 capture ${kind}: ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${ticks} ticks, ${runs} runs`,
      );
      if (kind === 'flood') expect(ticks).toBeGreaterThan(10);
      expect(holdProblems(gaps, 60)).toEqual([]);
    }, 120_000);

  for (const kind of ['flood', 'plain', 'key'] as const)
    it(`a 1 MiB transcript text (${kind}) through textAsync: p90 gap under 60 ms`, async () => {
      const key = apiKey();
      const redaction = new VaultRedaction(source(key));
      const text =
        kind === 'flood'
          ? flood(1 << 20)
          : `${kind === 'key' ? key : 'ordinary words '} and more text `.repeat(1 << 15).slice(0, 1 << 20);
      await redaction.read(async scope => await scope.textAsync?.(text.slice(0, 4000))); // warm
      const { gaps, total, ticks, runs } = await gapsOfRepeated(
        async () => await redaction.read(async scope => await scope.textAsync?.(text)),
      );
      console.log(
        `1 MiB text ${kind}: ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${ticks} ticks, ${runs} runs`,
      );
      if (kind === 'flood') expect(ticks).toBeGreaterThan(5);
      expect(holdProblems(gaps, 60)).toEqual([]);
    }, 120_000);

  it('redact() and redactData() of a 1 MiB flood (the transcript scrub) and of a 20,000-string tree: p90 gap under 60 ms', async () => {
    const redactor = new SecretRedactor(source(apiKey()));
    const text = flood(1 << 20);
    await redactor.redact(text.slice(0, 4000));
    const one = await gapsOfRepeated(async () => await redactor.redact(text));
    const tree = Array.from({ length: 20_000 }, (_, index) => ({ id: index, note: flood(200), tags: [flood(40)] }));
    const many = await gapsOfRepeated(async () => await redactor.redactData(tree));
    console.log(
      `1 MiB redact: ${describeGaps(one.gaps, 60)} (${one.ticks} ticks, ${one.runs} runs); 20,000-string tree: ${describeGaps(many.gaps, 60)} (${many.ticks} ticks, ${many.runs} runs)`,
    );
    expect(one.ticks).toBeGreaterThan(5);
    expect(holdProblems(one.gaps, 60)).toEqual([]);
    expect(many.ticks).toBeGreaterThan(5);
    expect(holdProblems(many.gaps, 60)).toEqual([]);
  }, 120_000);

  it('redactData() of a million numbers and of a 100,000-key object (nodes that are not text): p99 gap under 60 ms', async () => {
    const redactor = new SecretRedactor(source(apiKey()));
    const numbers = Array.from({ length: 1_000_000 }, (_, index) => index);
    const wide: Record<string, number> = {};
    for (let index = 0; index < 100_000; index++) wide[`key${index}`] = index;
    await redactor.redactData(numbers.slice(0, 1000));
    const list = await gapsOfRepeated(async () => await redactor.redactData(numbers));
    const object = await gapsOfRepeated(async () => await redactor.redactData(wide));
    console.log(
      `1,000,000 numbers: ${describeGaps(list.gaps, 60)} (${list.ticks} ticks, ${list.runs} runs); 100,000 keys: ${describeGaps(object.gaps, 60)} (${object.ticks} ticks, ${object.runs} runs)`,
    );
    expect(list.ticks).toBeGreaterThan(5);
    expect(holdProblems(list.gaps, 60)).toEqual([]);
    expect(object.ticks).toBeGreaterThan(5);
    expect(holdProblems(object.gaps, 60)).toEqual([]);
  }, 120_000);

  it('building the matcher for one 2 MiB multi-line secret (every other spelling of it too): p99 gap under 60 ms', async () => {
    const pem = `${Array.from({ length: (2 << 20) / 64 }, (_, index) => `line ${index} ${'x'.repeat(50)}`).join('\r\n')}\n`;
    await KeyedMatcher.build(new Map([['PEM', pem.slice(0, 4000)]]));
    const { gaps, total, ticks, runs } = await gapsOfRepeated(
      async () => await KeyedMatcher.build(new Map([['PEM', pem]])),
    );
    console.log(
      `build 2 MiB multi-line: ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${ticks} ticks, ${runs} runs`,
    );
    expect(ticks).toBeGreaterThan(5);
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 120_000);
});
