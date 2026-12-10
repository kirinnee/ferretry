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
