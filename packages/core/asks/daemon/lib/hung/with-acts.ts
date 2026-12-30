import type { ChangeMark, Mutation } from '@ferretry/kernel/worker-db';
import type { Plan } from '../store/queries.ts';
import type { AskId } from '../../../contract/v2/index.ts';
import { idNumber, idText } from '../store/rows.ts';
import {
  OFFERS,
  offersIn,
  planHeldOpen,
  planItemOf,
  planShowing,
  planShowingRequest,
  settleHung,
} from './statements.ts';

/** Several point reads of one moment ({@link AsksStorePort.together}). */
type Together = (plans: readonly Plan[]) => Promise<readonly (readonly unknown[])[]>;

const MOST_LOOKED_UP = 24;
/** A document or a title that may name a task: in a tab, in its links or in its words. */
const NAMES_WORK = /"fromWork"|"tasks"|&[BFIC]\d/u;

const ids = (rows: readonly unknown[] | undefined): readonly number[] =>
  ((rows ?? []) as readonly { readonly id: number }[]).map(row => row.id);

/**
 * A write with what it moves among the acts (`statements.ts`): the same transaction puts each question where it belongs, and every ask that this may move is
 * marked as changed, so a list on a device hears that a row left it or came. The marks are read before the write; the statements decide inside it. One mark
 * too many costs a row sent again. `moved` names those asks: an open page of one of them is told when the write is in.
 */
export async function withActs(
  mutation: Mutation,
  together: Together,
): Promise<{ readonly mutation: Mutation; readonly moved: readonly AskId[] }> {
  const touched = [
    ...new Set(
      (mutation.changes ?? []).flatMap(each => (each.entity === 'ask' && !each.tombstone ? [idNumber(each.id)] : [])),
    ),
  ];
  if (touched.length === 0) return { mutation, moved: [] };
  const [offers, ...rest] = await together([
    OFFERS,
    ...touched.flatMap(id => [planHeldOpen(id), planItemOf(id), planShowingRequest(id)]),
  ]);
  const known = (offers ?? []) as readonly { readonly key: string; readonly id: number }[];
  const freed = touched.map((_id, at) => ids(rest[at * 3]));
  const hosts = touched.flatMap((_id, at) => [...ids(rest[at * 3 + 1]), ...ids(rest[at * 3 + 2])]);
  const words = mutation.statements.flatMap(each =>
    (each.params ?? []).filter(param => typeof param === 'string' && NAMES_WORK.test(param)),
  ) as string[];
  const made = offersIn(mutation.statements);
  const moving = [
    ...made,
    ...known.filter(each => touched.includes(each.id) || freed.some(list => list.includes(each.id))),
  ];
  // A handful at most; past that one read would be too wide, and one mark too few costs no more than a later look.
  const homes =
    moving.length === 0
      ? []
      : (await together(moving.slice(0, MOST_LOOKED_UP).map(each => planShowing(each.key)))).flatMap(ids);
  const shownNow = known
    .filter(each => {
      const task = each.key.split('/').at(-1) ?? '';
      return words.some(text => text.includes(`"${task}"`) || text.includes(`&${task}`));
    })
    .map(each => each.id);
  // An older question about the same thing gives way.
  const elder = known.filter(each => made.some(one => one.key === each.key && one.id !== each.id)).map(each => each.id);
  const marked = new Set((mutation.changes ?? []).map(each => `${each.entity} ${each.id}`));
  const moved = [...new Set([...freed.flat(), ...hosts, ...homes, ...shownNow, ...elder])]
    .map(id => idText(id))
    .filter(id => !marked.has(`ask ${id}`));
  return {
    mutation: {
      ...mutation,
      statements: [...mutation.statements, ...touched.flatMap((id, at) => settleHung(id, freed[at] ?? []))],
      changes: [
        ...(mutation.changes ?? []),
        ...moved.map((id): ChangeMark => ({ entity: 'ask', id, tombstone: false })),
      ],
    },
    moved,
  };
}
