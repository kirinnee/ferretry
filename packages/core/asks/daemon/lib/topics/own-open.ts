/**
 * WHAT THIS FERRET ASKS ALREADY, told to a ferret that has just asked something new: its own questions that wait for the owner. One that shares the words
 * is refused before (`near.ts`); the same wish in other words is found by no rule, so the ferret is shown what it asked and judges, once. The item stands.
 * What another ferret has open is never named: an item belongs to its ferret.
 */
import { TOLD_SQL } from '../../find/plans.ts';
import { likenessTo, oneLine } from '../near.ts';
import { idText } from '../store/rows.ts';
import { MAX_OPEN_PER_FERRET } from '../store/statements.ts';
import type { TopicsContext } from './context.ts';
import { numberOf } from './service-parts.ts';

/** The most it names. */
export const OWN_NAMED = 5;
const LINE_PART = 60;

/** One the owner put off waits for them too. */
export const OWN_OPEN_SQL = `SELECT a.id, a.title, a.why FROM asks a JOIN ask_objects o ON o.ask_id = a.id LEFT JOIN ask_requests r ON r.ask_id = a.id WHERE a.raiser = ? AND a.state = 'open' AND a.id <> ? AND a.kind = 'agenda' AND a.raised_by = 'agent' AND a.raise_key IS NULL AND r.ask_id IS NULL AND a.waiting IS NOT 'ferret' AND NOT ${TOLD_SQL} ORDER BY a.id DESC LIMIT ${String(MAX_OPEN_PER_FERRET)}`;

const cut = (words: string): string => {
  const line = oneLine(words);
  return line.length <= LINE_PART ? line : `${line.slice(0, LINE_PART - 1).trimEnd()}…`;
};

/** The lines under the one that says its item was made. `undefined`: it asks nothing, or has no other question open. */
export async function ownOpen(
  ctx: TopicsContext,
  by: string,
  made: {
    readonly id: string;
    readonly title: string;
    readonly type: string;
    readonly overview?: readonly { readonly text: string }[] | undefined;
  },
): Promise<string | undefined> {
  if (made.type === 'got-it') return undefined;
  const rows = await ctx.deps.store.rows<{ readonly id: number; readonly title: string; readonly why: string }>({
    sql: OWN_OPEN_SQL,
    params: [by, numberOf(made.id)],
  });
  if (rows.length === 0) return undefined;
  const score = likenessTo({ title: made.title, ask: made.overview?.[0]?.text ?? made.title, said: '' });
  // The rows come newest first, and a sort keeps the order of equals: the likely ones, then the newest.
  const likely = rows
    .map(row => ({ row, near: score({ title: row.title, ask: row.why, said: '' }) }))
    .sort((one, other) => other.near - one.near)
    .slice(0, OWN_NAMED);
  const rest = rows.length - likely.length;
  return [
    `You have asked the owner before and they have not answered yet (${String(rows.length)}), the likeliest first:`,
    ...likely.map(
      ({ row }) =>
        `${idText(row.id)} «${cut(row.title)}»${oneLine(row.why) === oneLine(row.title) ? '' : `: "${cut(row.why)}"`}`,
    ),
    ...(rest > 0 ? [`and ${String(rest)} more: fy agenda ls`] : []),
    `Does ${made.id} ask for the same decision again, in other words? Never ask twice: fy agenda merge ${made.id} --into <its number> --same --why "<reason>" (your words go along, in a tab), and a choice or a field the first one lacks goes on it with fy agenda put. Another decision, or not sure: leave it as it is.`,
  ].join('\n');
}
