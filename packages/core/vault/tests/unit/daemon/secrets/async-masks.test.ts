import { describe, expect, it, spyOn } from 'bun:test';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { SecretRedactor } from '../../../../daemon/lib/secrets/redaction.ts';

/**
 * CORE-4b: the async, sliced ways to mask a capture (`cellsAsync`), a transcript (`textAsync`, `dataAsync`) and the
 * redactor's `redact` / `redactData` give EXACTLY the masks the synchronous ones do. The texts are flooded with the key's
 * public prefix and carry copies of the key at many offsets, so the vault's work budget pauses the scan in the middle
 * of a text over and over (each resume point is a slice edge); a copy found by one path and missed by the other fails.
 */
const KEY = `sk-ant-api03-${'Zq8vR2mXk9LpT4wYb7NcHd3FjS6gAe1UoIx'.repeat(3)}`;
const matchers = async () => ({ open: async () => ({ transient: new Map(), matchers: [await build()] }) });
const build = async () => await KeyedMatcher.build(new Map([['ANTHROPIC', KEY]]));
const redaction = async () => new VaultRedaction(await matchers());

/** A flood of the key's public prefix with a copy of the key every `every` characters, from `first`. */
const flooded = (size: number, every: number, first: number): { text: string; at: number[] } => {
  const flood = 'sk-ant-api03'.repeat(Math.ceil(size / 12));
  let text = '';
  const at: number[] = [];
  let next = first;
  while (text.length < size) {
    if (text.length >= next) {
      at.push(text.length);
      text += KEY;
      next += every;
    } else text += flood.slice(0, Math.min(11, next - text.length) || 11);
  }
  return { text, at };
};

const starred = (text: string, at: readonly number[]): string => {
  let out = text;
  for (const start of at) out = out.slice(0, start) + '*'.repeat(KEY.length) + out.slice(start + KEY.length);
  return out;
};

const occurrences = (text: string): number[] => {
  const found: number[] = [];
  for (let from = text.indexOf(KEY); from !== -1; from = text.indexOf(KEY, from + 1)) found.push(from);
  return found;
};

describe('the async text, data and cells give the right masks, at every slice edge', () => {
  for (const [every, first] of [
    [211, 0],
    [499, 7],
    [1013, 11],
  ] as const)
    it(`textAsync: a key every ${every} characters from ${first}, in a flood`, async () => {
      const { text } = flooded(160_000, every, first);
      const scope = await redaction();
      // Over 64 KiB the synchronous text refuses (sync-text-cap.test.ts); the oracle is the plain replacement of each copy.
      const sliced = await scope.read(async s => await s.textAsync?.(text));
      expect(sliced).toBe(text.split(KEY).join('[redacted:ANTHROPIC]'));
      expect(sliced?.includes(KEY)).toBe(false);
      expect(sliced?.split('[redacted:ANTHROPIC]').length).toBe(occurrences(text).length + 1);
    }, 60_000);

  it('textAsync with cut (a truncated child output): the same masks as the synchronous cut, a tail prefix included', async () => {
    const { text } = flooded(40_000, 997, 3);
    const redactor = new SecretRedactor(await matchers());
    for (const tail of ['', KEY.slice(0, 5), KEY.slice(0, 12), KEY.slice(0, 40), `${KEY.slice(0, 20)}\ufffd`]) {
      const cut = text + tail;
      const [sync, sliced] = await redactor.scoped(async scrub => [
        scrub.text(cut, true),
        await scrub.textAsync(cut, true),
      ]);
      expect(sliced).toBe(sync);
      // What the cut left of the key at its end is hidden, however short.
      expect(tail === '' || !sync.endsWith(tail.replace('\ufffd', ''))).toBe(true);
    }
    expect(await redactor.redact(text)).toBe(await redactor.batch(scrub => scrub.text(text)));
  }, 60_000);

  it('cellsAsync: a key every few hundred cells, wrapped across rows at every column, in a flood', async () => {
    const width = 192;
    const rows = 300;
    const { text, at } = flooded(width * rows, 389, 5);
    const flat = text.slice(0, width * rows);
    // The grid's last row may cut a key short: only whole copies are expected to be masked.
    const whole = at.filter(start => start + KEY.length <= flat.length);
    const grid = {
      columns: width,
      rows: Array.from({ length: rows }, (_, row) => [...flat.slice(row * width, (row + 1) * width)]),
    };
    const scope = await redaction();
    const [sync, sliced] = await scope.read(async s => [s.cells(grid), await s.cellsAsync?.(grid)]);
    expect(sliced).toEqual(sync);
    expect(sync?.rows.map(row => row.join('')).join('')).toBe(starred(flat, whole));
    // The key wrapped across a row break is masked on both sides of it.
    expect(whole.some(start => Math.floor(start / width) !== Math.floor((start + KEY.length - 1) / width))).toBe(true);
  }, 60_000);

  it('cells: a grid over 64 KiB throws instead of holding the thread (cellsAsync takes it)', async () => {
    const grid = { columns: 200, rows: Array.from({ length: 400 }, () => [...'x'.repeat(200)]) };
    const scope = await redaction();
    await expect(scope.read(s => s.cells(grid))).rejects.toThrow('cellsAsync');
    expect((await scope.read(async s => await s.cellsAsync?.(grid)))?.rows.length).toBe(400);
  });

  it('dataAsync and redactData: every string and key of a tree, the same masks as data', async () => {
    const { text } = flooded(30_000, 701, 2);
    const tree = {
      [`key ${KEY}`]: [text, { nested: `${KEY} and ${text.slice(0, 1000)}` }, 7, null, true],
      plain: 'nothing here',
      list: Array.from({ length: 300 }, (_, index) => `item ${index} ${KEY}`),
    };
    const redactor = new SecretRedactor(await matchers());
    const sync = await new SecretRedactor(await matchers()).batch(s => s.data(tree));
    expect(await redactor.redactData(tree)).toEqual(sync);
    expect(JSON.stringify(sync).includes(KEY)).toBe(false);
  }, 60_000);

  it('a slow walk hands the loop a turn between steps and still gives the same masks (cellsAsync, dataAsync)', async () => {
    // Every clock read is 9 ms later than the last, so the 8 ms slice has always passed: every pace point really yields.
    const { text } = flooded(20_000, 313, 4);
    const grid = {
      columns: 200,
      rows: Array.from({ length: 100 }, (_, row) => [...text.slice(row * 200, row * 200 + 200)]),
    };
    const tree = {
      list: Array.from({ length: 40 }, (_, index) => `item ${index} ${KEY}`),
      nested: { text: text.slice(0, 3000) },
    };
    const scope = await redaction();
    const redactor = new SecretRedactor(await matchers());
    const expected = await scope.read(s => s.cells(grid));
    const expectedTree = await redactor.batch(s => s.data(tree));
    let now = 0;
    const clock = spyOn(performance, 'now').mockImplementation(() => (now += 9));
    try {
      expect(await scope.read(async s => await s.cellsAsync?.(grid))).toEqual(expected);
      expect(await redactor.redactData(tree)).toEqual(expectedTree);
    } finally {
      clock.mockRestore();
    }
  }, 60_000);
});
