/**
 * Review round 2 of scroll back. S1: the page budget bounds the COMPLETE projected row (tool metadata included). S2 (security): a
 * secret is matched on the ORIGINAL stored text and sliced afterwards, and a stored text with internal cuts (the head-and-tail
 * format) never shows a fragment of a secret at a cut boundary.
 */
import { describe, expect, test } from 'bun:test';
import type { TailOlderResult, TailRecord } from '@ferretry/core-ferrets/contract';
import { jsonBytes } from '../../../../daemon/lib/tail/rows.ts';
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
const BIG_MARK = `[masked:${'X'.repeat(3_000)}]`;
const MARK = `[masked:${'X'.repeat(40)}]`;
const IDENTITY = 'a'.repeat(16);

/** The read-time mask of one read, with the secret registered AFTER the rows were stored. */
const maskWith = (mark: string): StoredMasks => ({
  text: async text => text.split(SECRET).join(mark),
  heldBack: text => {
    for (let held = Math.min(text.length, SECRET.length - 1); held > 0; held -= 1)
      if (SECRET.startsWith(text.slice(text.length - held))) return held;
    return 0;
  },
  // How many LEADING characters could be the END of a secret a cut took the start of.
  leadingHeld: text => {
    for (let held = Math.min(text.length, SECRET.length - 1); held > 0; held -= 1)
      if (SECRET.endsWith(text.slice(0, held))) return held;
    return 0;
  },
});
const masks = maskWith(MARK);

/** Every 4-character piece of the secret: none of them may appear in anything an answer says. */
const PIECES = Array.from({ length: SECRET.length - 3 }, (_, i) => SECRET.slice(i, i + 4));
const leaks = (value: unknown): string[] => {
  const text = JSON.stringify(value);
  return PIECES.filter(piece => text.includes(piece));
};

const sourceOf = (offset: number) => ({ via: 'transcript' as const, identity: IDENTITY, offset, length: 100 });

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
    search: async () => ({ ok: false, why: 'host-down', sentence: 'not asked' }),
    around: async (_f, place, before, after) => {
      if ('recordId' in place) return { ok: false, why: 'unknown-row', sentence: 'not asked' };
      const from = records.findIndex(item => item.source?.offset === place.offset);
      if (from < 0) return { ok: false, why: 'unknown-place', sentence: 'This place is not in the conversation log.' };
      return {
        ok: true,
        value: {
          records: records.slice(Math.max(0, from - before), from + 1 + after),
          hit: (records[from] as TailRecord).recordId,
          below: from - before > 0 ? 'more' : 'start',
          above: from + 1 + after < records.length ? 'more' : 'head',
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

/** A valid stored row of about 49 KB whose metadata EXPANDS once the late mask runs: 64 domains each holding the secret. */
const expanding = (seq: number, more: Partial<TailRecord> = {}): TailRecord =>
  record(seq, {
    kind: 'tool-call',
    text: 'run it',
    tool: { name: SECRET.repeat(10), id: SECRET },
    source: sourceOf((seq - 1) * 100),
    app: {
      server: 'srv',
      tool: SECRET,
      resourceUri: `ui://${SECRET}`,
      sha256: 'a'.repeat(64),
      bytes: 10,
      csp: {
        connectDomains: Array.from({ length: 64 }, () => SECRET),
        resourceDomains: Array.from({ length: 64 }, () => SECRET),
      },
    },
    ...more,
  });

describe('S1: the budget bounds the complete projected row, metadata included', () => {
  const big = maskWith(BIG_MARK);

  test('a page of rows whose metadata expands is never empty-with-more: a row that cannot fit stands as a shortened row with a cursor', async () => {
    const page = must(await olderOf(deps([expanding(1), expanding(2)]), 'oak', { max: 50 }, big));
    expect(jsonBytes(page as never)).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
    expect(page.rows.length).toBeGreaterThan(0);
    expect(page.next).not.toBeNull();
    expect(page.rows.at(-1)).toMatchObject({ id: 'r2', shortened: true });
    expect(leaks(page)).toEqual([]);
  });

  test('reading down: the same; the cursor is on the shortened row', async () => {
    const page = must(await afterOf(deps([expanding(1), expanding(2)]), 'oak', { max: 50 }, big));
    expect(jsonBytes(page as never)).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
    expect(page.rows.length).toBeGreaterThan(0);
    expect(page.next).not.toBeNull();
    expect(page.rows[0]).toMatchObject({ id: 'r1', shortened: true });
    expect(leaks(page)).toEqual([]);
  });

  test('around: the hit alone may weigh more than the budget; the answer still fits and still holds the hit', async () => {
    const records = [expanding(1), expanding(2), expanding(3)];
    const found = must(
      await aroundOf(deps(records), 'oak', { identity: IDENTITY, offset: 100, before: 1, after: 1 }, big),
    );
    expect(jsonBytes(found as never)).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
    expect(found.rows.map(row => row.id)).toContain('r2');
    expect(found.rows.find(row => row.id === 'r2')).toMatchObject({ shortened: true });
    expect(leaks(found)).toEqual([]);
  });

  test('a whole record whose metadata alone passes the cap still answers inside the cap, shortened', async () => {
    const answer = must(await wholeOf(deps([expanding(1)]), 'oak', 'r1', big));
    expect(jsonBytes(answer as never)).toBeLessThanOrEqual(WHOLE_RECORD_BYTES);
    expect(answer.row).toMatchObject({ id: 'r1', shortened: true });
    expect(leaks(answer)).toEqual([]);
  });
});

describe('S2: the secret is matched on the ORIGINAL stored text, then sliced', () => {
  const sliced = (text: string, more: Partial<TailRecord> = {}) =>
    record(1, { text, clipped: 90_000, source: sourceOf(0), ...more });
  const views = async (stored: TailRecord, mask: StoredMasks): Promise<unknown[]> => {
    const one = deps([stored]);
    return [
      must(await olderOf(one, 'oak', { max: 5 }, mask)),
      must(await afterOf(one, 'oak', { max: 5 }, mask)),
      must(await aroundOf(one, 'oak', { identity: IDENTITY, offset: 0, before: 1, after: 1 }, mask)),
      must(await wholeOf(one, 'oak', 'r1', mask)),
    ];
  };

  test('a COMPLETE secret near the end of a shortened text is masked whole, never sliced into a readable start', async () => {
    for (let after = 0; after < 30; after += 1)
      for (const answer of await views(sliced(`${'a'.repeat(300)}${SECRET}${'b'.repeat(after)}`), masks))
        expect([after, leaks(answer)]).toEqual([after, []]);
  });

  test('a secret registered after storage that spans the head-and-tail cut shows no fragment of 4 or more characters', async () => {
    for (let head = 4; head < SECRET.length; head += 1)
      for (let tail = 4; tail < SECRET.length; tail += 1) {
        const text = `${'a'.repeat(200)}${SECRET.slice(0, head)}\n…\n${SECRET.slice(SECRET.length - tail)}${'b'.repeat(200)}`;
        for (const answer of await views(sliced(text), masks))
          expect([head, tail, leaks(answer)]).toEqual([head, tail, []]);
      }
  });

  test('a complete secret inside either half of a head-and-tail text is masked as usual', async () => {
    const text = `x ${SECRET} y\n…\nz ${SECRET} w`;
    const answer = must(await wholeOf(deps([sliced(text)]), 'oak', 'r1', masks));
    expect(leaks(answer)).toEqual([]);
    expect(String(answer.row.text)).toContain('x ');
    expect(String(answer.row.text)).toContain('\n…\n');
  });

  test('a secret that spans the page clip never appears (mask, then slice)', async () => {
    for (let before = 16_000; before < 16_500; before += 3) {
      const stored = record(1, { text: `${'a'.repeat(before)}${SECRET}${'b'.repeat(500)}`, source: sourceOf(0) });
      for (const answer of await views(stored, masks)) expect([before, leaks(answer)]).toEqual([before, []]);
    }
  });
});

describe('S2 fail closed: a scope that cannot say what ends a secret hides the whole part after a cut', () => {
  test("the head part shows (less what could start a secret), the part after the log's own cut is not shown at all", async () => {
    const { leadingHeld: _gone, ...blind } = masks;
    const stored = record(1, {
      text: `plain head text\n…\n${SECRET.slice(5)} tail words`,
      clipped: 90_000,
      source: sourceOf(0),
    });
    const answer = must(await wholeOf(deps([stored]), 'oak', 'r1', blind));
    expect(answer.row.text).toBe('plain head text\n…\n');
    expect(leaks(answer)).toEqual([]);
  });
});

describe('S2 with the real floor: a scope always holds back at least 11 characters at a cut', () => {
  /** As the vault's scope answers: never less than the last 11 characters at the end, and the same floor at the start of a part. */
  const floored: StoredMasks = {
    text: masks.text,
    heldBack: text => Math.min(text.length, Math.max(11, masks.heldBack?.(text) ?? 0)),
    leadingHeld: text => Math.min(text.length, Math.max(11, masks.leadingHeld?.(text) ?? 0)),
  };

  test('a COMPLETE secret that the held end would cut open is hidden whole, at every distance from the end', async () => {
    for (let after = 0; after < 30; after += 1) {
      const stored = record(1, {
        text: `${'a'.repeat(300)}${SECRET}${'b'.repeat(after)}`,
        clipped: 90_000,
        source: sourceOf(0),
      });
      const answer = must(await wholeOf(deps([stored]), 'oak', 'r1', floored));
      expect([after, leaks(answer)]).toEqual([after, []]);
      expect(String(answer.row.text).startsWith('a'.repeat(200))).toBe(true);
    }
  });

  test('a COMPLETE secret that the held start of a part after a cut would cut open is hidden whole', async () => {
    for (let before = 0; before < 30; before += 1) {
      const stored = record(1, {
        text: `head text\n…\n${'c'.repeat(before)}${SECRET}${'d'.repeat(300)}`,
        clipped: 90_000,
        source: sourceOf(0),
      });
      const answer = must(await wholeOf(deps([stored]), 'oak', 'r1', floored));
      expect([before, leaks(answer)]).toEqual([before, []]);
      expect(String(answer.row.text).endsWith('d'.repeat(200))).toBe(true);
    }
  });
});

describe('S1: a row with no tool also gets its compact row', () => {
  test('metadata alone over the cap, no tool: the same id, shortened', async () => {
    const { tool: _none, ...bare } = expanding(1);
    const page = must(await olderOf(deps([bare as TailRecord]), 'oak', { max: 5 }, maskWith(BIG_MARK)));
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]).toMatchObject({ id: 'r1', shortened: true });
    expect(page.rows[0]).not.toHaveProperty('tool');
    expect(page.next).toBe('1.1');
  });
});
