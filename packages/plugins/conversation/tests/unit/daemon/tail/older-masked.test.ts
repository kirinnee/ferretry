import { describe, expect, test } from 'bun:test';
import type { TailOlderResult, TailRecord } from '@ferretry/core-ferrets/contract';
import { jsonBytes, ROW_MAX_BYTES } from '../../../../daemon/lib/tail/rows.ts';
import {
  afterOf,
  aroundOf,
  OLDER_PAGE_BYTES,
  olderOf,
  type OlderDeps,
  type StoredMasks,
  WHOLE_RECORD_BYTES,
  wholeOf,
} from '../../../../daemon/lib/tail/older.ts';
import { record } from './support.ts';

const SECRET = 'sk-live-77aa-ZZ91';
const MARK = `[masked:${'X'.repeat(40)}]`;

/** A read-time mask that GROWS what it masks (a short secret becomes a long marker), as a real redaction can. */
const masks: StoredMasks = {
  text: async text => text.split(SECRET).join(MARK),
  // How many trailing characters could be the START of the secret that a longer text would complete.
  heldBack: text => {
    for (let held = Math.min(text.length, SECRET.length - 1); held > 0; held -= 1)
      if (SECRET.startsWith(text.slice(text.length - held))) return held;
    return 0;
  },
};

/** Every 4-character piece of the secret: none of them may appear in anything the route says. */
const PIECES = Array.from({ length: SECRET.length - 3 }, (_, i) => SECRET.slice(i, i + 4));
const leaks = (value: unknown): string[] => {
  const text = JSON.stringify(value);
  return PIECES.filter(piece => text.includes(piece));
};

const sourceOf = (seq: number, offset = (seq - 1) * 100) => ({
  via: 'transcript' as const,
  identity: 'a'.repeat(16),
  offset,
  length: 100,
});

function deps(records: readonly TailRecord[]): OlderDeps {
  const head = { epoch: 1, seq: records.length };
  return {
    page: async (_f, _b, max) => ({
      ok: true,
      value: { records: records.slice(-max), below: records.length > max ? 'more' : 'start', head },
    }),
    after: async (_f, _a, max) => ({
      ok: true,
      value: { records: records.slice(0, max), above: records.length > max ? 'more' : 'head', head },
    }),
    // As the host answers: the whole line at the place, `before` rows below it and `after` rows above it.
    search: async () => ({ ok: false, why: 'host-down', sentence: 'not asked' }),
    around: async (_f, place, before, after) => {
      if ('recordId' in place) return { ok: false, why: 'unknown-row', sentence: 'not asked' };
      const from = records.findIndex(item => item.source?.offset === place.offset);
      if (from < 0) return { ok: false, why: 'unknown-place', sentence: 'This place is not in the conversation log.' };
      let line = from;
      while (records[line + 1]?.source?.offset === place.offset) line += 1;
      const low = Math.max(0, from - before);
      return {
        ok: true,
        value: {
          records: records.slice(low, line + 1 + after),
          hit: (records[from] as TailRecord).recordId,
          below: low > 0 ? 'more' : 'start',
          above: line + 1 + after < records.length ? 'more' : 'head',
          head,
        },
      };
    },
    record: async (_f, id) => ({ ok: true, value: { record: records.find(item => item.recordId === id) ?? null } }),
  };
}
const must = <T>(answer: TailOlderResult<T>): T => {
  if (!answer.ok) throw new Error(answer.sentence);
  return answer.value;
};

describe('the byte budget is the FINAL masked answer, envelope included (review point 2)', () => {
  test('a page whose masks grow it ten times over still fits the budget; the cursor is the oldest row KEPT', async () => {
    // 60 rows of ~5 KB of text that holds the secret 300 times: masked, each row is about 14 KB.
    const grown = Array.from({ length: 60 }, (_, i) =>
      record(i + 1, { text: `${SECRET} `.repeat(300), source: sourceOf(i + 1) }),
    );
    const page = must(await olderOf(deps(grown), 'oak', { max: 50 }, masks));
    expect(jsonBytes(page as never)).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
    expect(page.rows.length).toBeGreaterThan(0);
    expect(page.rows.length).toBeLessThan(50);
    expect(page.rows.at(-1)?.id).toBe('r60');
    expect(page.next).toBe(`1.${60 - page.rows.length + 1}`);
    expect(page.below).toBe('more');
    expect(leaks(page)).toEqual([]);
  });

  test('reading down: the same, and the cursor is the newest row kept', async () => {
    const grown = Array.from({ length: 60 }, (_, i) => record(i + 1, { text: `${SECRET} `.repeat(300) }));
    const page = must(await afterOf(deps(grown), 'oak', { max: 50 }, masks));
    expect(jsonBytes(page as never)).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
    expect(page.rows.length).toBeLessThan(50);
    expect(page.next).toBe(`1.${page.rows.length}`);
    expect(page.above).toBe('more');
    expect(leaks(page)).toEqual([]);
  });

  test('around: grown outwards inside the final budget, and `first` / `last` follow the rows kept', async () => {
    const grown = Array.from({ length: 40 }, (_, i) =>
      record(i + 1, { text: `${SECRET} `.repeat(300), source: sourceOf(i + 1) }),
    );
    const found = must(
      await aroundOf(deps(grown), 'oak', { identity: 'a'.repeat(16), offset: 2000, before: 25, after: 25 }, masks),
    );
    expect(jsonBytes(found as never)).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
    expect(found.rows.map(row => row.id)).toContain(found.hit);
    expect(found.first).toBe(`1.${found.rows.length === 0 ? 0 : Number(String(found.rows[0]?.id).slice(1))}`);
    expect(found.below).toBe('more');
    expect(found.above).toBe('more');
    expect(leaks(found)).toEqual([]);
  });

  test('a whole record the masks grow past the cap is cut by the FINAL cap and says it is `shortened`', async () => {
    const big = record(1, { text: `${SECRET}\n`.repeat(7_000) });
    const answer = must(await wholeOf(deps([big]), 'oak', 'r1', masks));
    expect(jsonBytes(answer as never)).toBeLessThanOrEqual(WHOLE_RECORD_BYTES);
    expect(answer.row.shortened).toBe(true);
    expect(leaks(answer)).toEqual([]);
    const small = must(await wholeOf(deps([record(1, { text: `key ${SECRET}` })]), 'oak', 'r1', masks));
    expect(small.row).toMatchObject({ id: 'r1', text: `key ${MARK}` });
    expect('shortened' in small.row).toBe(false);
  });
});

describe('a secret is masked BEFORE any cut (review point 3)', () => {
  const across = (before: number, more: Partial<TailRecord> = {}) =>
    record(1, { text: `${'a'.repeat(before)}${SECRET}${'b'.repeat(200)}`, source: sourceOf(1, 0), ...more });

  test('G163 a secret that crosses the row clip, at every place near it, never appears, in a page, a read down, around or a whole record', async () => {
    // The row's own bound is 16 KiB of JSON; the secret is slid across it, one character at a time.
    for (let before = ROW_MAX_BYTES - 260; before < ROW_MAX_BYTES + 20; before += 1) {
      const one = deps([across(before)]);
      const seen = [
        must(await olderOf(one, 'oak', { max: 5 }, masks)),
        must(
          await afterOf(
            {
              ...one,
              after: async () => ({ ok: true, value: { records: [across(before)], above: 'head', head: null } }),
            },
            'oak',
            { max: 5 },
            masks,
          ),
        ),
        must(await aroundOf(one, 'oak', { identity: 'a'.repeat(16), offset: 0, before: 1, after: 1 }, masks)),
        must(await wholeOf(one, 'oak', 'r1', masks)),
      ];
      for (const answer of seen) expect([before, leaks(answer)]).toEqual([before, []]);
    }
  });

  test('a secret that crosses the FINAL cap of a whole record never appears either', async () => {
    for (let before = 0; before < 400; before += 7) {
      const text = `${'a'.repeat(WHOLE_RECORD_BYTES - 700 + before)}${SECRET}${'b'.repeat(2_000)}`;
      const answer = must(await wholeOf(deps([record(1, { text })]), 'oak', 'r1', masks));
      expect([before, leaks(answer)]).toEqual([before, []]);
    }
  });

  test('a text the log itself shortened may end inside a secret: that tail is held back, never shown', async () => {
    for (let kept = 1; kept < SECRET.length; kept += 1) {
      const stored = record(1, {
        text: `${'a'.repeat(300)}${SECRET.slice(0, kept)}`,
        clipped: 90_000,
        source: sourceOf(1, 0),
      });
      const one = deps([stored]);
      for (const answer of [
        must(await olderOf(one, 'oak', { max: 5 }, masks)),
        must(await wholeOf(one, 'oak', 'r1', masks)),
        must(await aroundOf(one, 'oak', { identity: 'a'.repeat(16), offset: 0, before: 1, after: 1 }, masks)),
      ])
        expect([kept, leaks(answer)]).toEqual([kept, []]);
    }
    // The same for a tool's text that its harness's record shortened: it says so at its end, and still does.
    for (let kept = 1; kept < SECRET.length; kept += 1)
      for (const clipped of [{}, { clipped: 90_000 }]) {
        const text = `${'a'.repeat(300)}${SECRET.slice(0, kept)}…[truncated]`;
        const answer = must(
          await wholeOf(deps([record(1, { kind: 'tool-result', text, ...clipped })]), 'oak', 'r1', masks),
        );
        expect([kept, leaks(answer)]).toEqual([kept, []]);
        expect(answer.row.text).toBe(`${'a'.repeat(300)}…[truncated]`);
      }
    // Without a way to tell what could start a secret, a shortened text is not shown at all.
    const blind = must(
      await wholeOf(deps([record(1, { text: 'plain words', clipped: 90_000 })]), 'oak', 'r1', {
        text: async text => text,
      }),
    );
    expect(blind.row.text).toBe('');
  });
});

describe('around: the whole line at the place is the hit (review point 4)', () => {
  test('two rows of one line with after=0 both come; a line the budget cuts says `above: more` and gives nothing above', async () => {
    const line = [
      record(1, { source: sourceOf(1, 0) }),
      record(2, { source: sourceOf(2, 100) }),
      record(3, { source: sourceOf(3, 100) }),
      record(4, { source: sourceOf(4, 200) }),
    ];
    const found = must(
      await aroundOf(deps(line), 'oak', { identity: 'a'.repeat(16), offset: 100, before: 1, after: 0 }, masks),
    );
    expect(found.rows.map(row => row.id)).toEqual(['r1', 'r2', 'r3']);
    expect(found.hit).toBe('r2');
    expect(found.last).toBe('1.3');
    expect(found.above).toBe('more');
    const many = Array.from({ length: 20 }, (_, i) =>
      record(i + 2, { text: 'y'.repeat(ROW_MAX_BYTES - 200), source: sourceOf(i + 2, 100) }),
    );
    const cut = must(
      await aroundOf(
        deps([record(1, { source: sourceOf(1, 0) }), ...many, record(22, { source: sourceOf(22, 400) })]),
        'oak',
        { identity: 'a'.repeat(16), offset: 100, before: 1, after: 3 },
        masks,
      ),
    );
    expect(jsonBytes(cut as never)).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
    expect(cut.above).toBe('more');
    expect(cut.rows.some(row => row.id === 'r22')).toBe(false);
    expect(cut.rows.length).toBeLessThan(21);
  });
});
