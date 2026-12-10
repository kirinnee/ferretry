import { afterAll, expect, test } from 'bun:test';
import type { AskState } from '../../../../contract/v2/index.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { readerOf, seed, setState } from '../../../support/daemon/find-rig.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

const STATES: readonly AskState[] = ['open', 'answered', 'dismissed', 'archived'];
const RANK = new Map(STATES.map((state, rank) => [state, rank]));

interface Model {
  id: string;
  state: AskState;
  urgency: number;
  at: string;
}

const SORTS = {
  '-at': (a: Model, b: Model) => (a.at < b.at ? 1 : a.at > b.at ? -1 : Number(b.id.slice(1)) - Number(a.id.slice(1))),
  at: (a: Model, b: Model) => (a.at < b.at ? -1 : a.at > b.at ? 1 : Number(a.id.slice(1)) - Number(b.id.slice(1))),
  '-urgency': (a: Model, b: Model) =>
    b.urgency - a.urgency || (a.at < b.at ? 1 : a.at > b.at ? -1 : Number(b.id.slice(1)) - Number(a.id.slice(1))),
} as const;

async function walk(query: Record<string, unknown>): Promise<string[]> {
  const reader = readerOf(rig);
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await reader.find('plugin-a', { ...query, ...(cursor === undefined ? {} : { cursor }) } as never);
    seen.push(...page.rows.map(row => row.id));
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return seen;
}

test('several states list open first, then answered, dismissed, archived, each in the asked sort, equal to a plain model', async () => {
  const refs = await seed(rig, 40, n => ({ urgency: n % 4 }));
  for (const [index, ref] of refs.entries())
    if (index % 5 !== 0) await setState(rig, ref, STATES[index % 4] as AskState);
  const read = await rig
    .db()
    .read<{ id: number; state: AskState; urgency: number; raised_at: string }>(
      'SELECT id, state, urgency, raised_at FROM asks LIMIT 100',
    );
  if (!read.ok) throw new Error(read.error.kind);
  const rows = read.value;
  const model: Model[] = rows.map(row => ({
    id: `A${row.id}`,
    state: row.state,
    urgency: row.urgency,
    at: row.raised_at,
  }));
  for (const sort of ['-at', 'at', '-urgency'] as const)
    for (const limit of [1, 7, 100]) {
      const expected = STATES.flatMap(state => model.filter(row => row.state === state).sort(SORTS[sort])).map(
        row => row.id,
      );
      // The caller's state order is not the list order.
      const seen = await walk({ state: ['dismissed', 'open', 'archived', 'answered'], sort, limit });
      expect(seen).toEqual(expected);
      expect(RANK.size).toBe(4);
    }
});

test('a write between two pages neither repeats nor skips a row the walk had not reached', async () => {
  const reader = readerOf(rig);
  const query = { state: ['open'], limit: 5 } as never;
  const first = await reader.find('plugin-a', query);
  const before = new Set(first.rows.map(row => row.id));
  await seed(rig, 2);
  const second = await reader.find('plugin-a', { ...(query as object), cursor: first.next as string } as never);
  for (const row of second.rows) expect(before.has(row.id)).toBe(false);
  expect(second.rows.length).toBeGreaterThan(0);
});

test('M1: an ask whose state changes between two pages of a multi-state walk is seen again, never lost — and the delta since page one reports the move', async () => {
  const fresh = await asksRig();
  try {
    const refs = await seed(fresh, 4);
    const reader = readerOf(fresh);
    const query = { state: ['open', 'answered'], limit: 2 } as never;
    const first = await reader.find('plugin-a', query);
    const firstIds = first.rows.map(row => String(row.id));
    // The newest ask (already served on page one) is answered between the pages: it now sorts into the answered range.
    await setState(fresh, firstIds[0] as string, 'answered');
    const seen = [...firstIds];
    let cursor = first.next ?? undefined;
    while (cursor !== undefined) {
      const page = await reader.find('plugin-a', { ...(query as object), cursor } as never);
      seen.push(...page.rows.map(row => String(row.id)));
      cursor = page.next ?? undefined;
    }
    // Stated rule (contract `Page`): a move may show an id twice in one walk; a client applies rows by id. Nothing is lost.
    expect([...new Set(seen)].sort()).toEqual([...refs].sort());
    expect(seen.filter(id => id === firstIds[0])).toHaveLength(2);
    // And the delta from page one's version carries the move, so the final row for that id is the answered one.
    const delta = await reader.find('plugin-a', { ...(query as object), since: first.version } as never);
    expect(delta.rows.map(row => [String(row.id), row.state])).toEqual([[firstIds[0] as string, 'answered']]);
  } finally {
    await fresh.dispose();
  }
});

test('M1: an ask that moves to an EARLIER state behind the cursor is skipped by the walk and reported by the delta', async () => {
  const fresh = await asksRig();
  try {
    const refs = await seed(fresh, 4);
    await setState(fresh, refs[0] as string, 'answered'); // the oldest ask starts in the later range
    const reader = readerOf(fresh);
    const query = { state: ['open', 'answered'], limit: 2 } as never;
    const first = await reader.find('plugin-a', query);
    await setState(fresh, refs[0] as string, 'open'); // moved to a range the walk has passed through
    const seen = first.rows.map(row => String(row.id));
    let cursor = first.next ?? undefined;
    while (cursor !== undefined) {
      const page = await reader.find('plugin-a', { ...(query as object), cursor } as never);
      seen.push(...page.rows.map(row => String(row.id)));
      cursor = page.next ?? undefined;
    }
    const delta = await reader.find('plugin-a', { ...(query as object), since: first.version } as never);
    expect(delta.rows.map(row => [String(row.id), row.state])).toEqual([[refs[0] as string, 'open']]);
    // Walk + delta together cover every ask.
    expect([...new Set([...seen, ...delta.rows.map(row => String(row.id))])].sort()).toEqual([...refs].sort());
  } finally {
    await fresh.dispose();
  }
});
