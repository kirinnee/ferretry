/**
 * WHAT THE OWNER WAS ASKED ABOUT A TASK, and when they answered: from the items Asks holds, never from what a ferret says of them. An item
 * belongs to the task when it names it (its links, or the task it stands on); one that names no task belongs to it when a ferret raised it
 * while it was at this task alone, and then it is only a wait, never the yes to the result.
 */
import { type AskRow, type AsksApiV2, ASK_STATES, isOwner } from '@ferretry/core-asks/contract/v2';
import type { Range, Stretch } from './clock.ts';
import type { OwnerReply } from './story.ts';

type Asks = Pick<AsksApiV2, 'find' | 'show' | 'readAgenda'>;

const PAGE = 100;
/** The most ferrets whose items are looked at, items that are opened, and items open at one moment (Asks answers "busy" to a crowd). */
const MAX_FERRETS = 10;
const MAX_ITEMS = 60;
const AT_ONCE = 4;

export interface Asked {
  readonly waits: readonly Stretch[];
  readonly replies: readonly OwnerReply[];
  /** Some items were not looked at: a read failed, or there were too many. */
  readonly short: boolean;
}

export interface AskedOf {
  readonly task: string;
  /** The task and everything below it. */
  readonly family: ReadonlySet<string>;
  /** The ferrets on it and when each was at this task alone. */
  readonly ferrets: ReadonlyMap<string, readonly Range[]>;
  readonly whole: Range;
}

const inEach = async <T, R>(items: readonly T[], read: (item: T) => Promise<R>): Promise<readonly R[]> => {
  const out: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let at = next++; at < items.length; at = next++) out[at] = await read(items[at] as T);
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker));
  return out;
};

/** The stretches one item waited for its owner: from when it was raised, or from the answer before, to each answer. */
export const waitsOf = (raised: number, answers: readonly number[], end: number): readonly Stretch[] => {
  const out: Stretch[] = [];
  let from = raised;
  for (const at of [...answers].sort((a, b) => a - b)) {
    if (at > from) out.push({ part: 'waiting-you', from, to: at });
    from = Math.max(from, at);
  }
  if (end > from) out.push({ part: 'waiting-you', from, to: end });
  return out;
};

const NOTHING = { waits: [], replies: [] } as const;

export async function readAsked(asks: Asks, of: AskedOf): Promise<Asked> {
  let short = false;
  const find = async (scope: string): Promise<readonly AskRow[]> => {
    try {
      const page = await asks.find({ in: scope, state: [...ASK_STATES], sort: '-at', limit: PAGE });
      if (page.next !== null && Date.parse(page.rows.at(-1)?.at ?? '') > of.whole.from) short = true;
      return page.rows;
    } catch {
      short = true;
      return [];
    }
  };
  const ferrets = [...of.ferrets.keys()];
  if (ferrets.length > MAX_FERRETS) short = true;
  const scopes = [`task:${of.task}`, ...ferrets.slice(0, MAX_FERRETS).map(ferret => `ferret:${ferret}`)];
  const rows = new Map((await inEach(scopes, find)).flat().map(row => [row.id, row] as const));
  const near = [...rows.values()].filter(
    row => Date.parse(row.at) < of.whole.to && Date.parse(row.at) >= of.whole.from,
  );
  if (near.length > MAX_ITEMS) short = true;

  const one = async (row: AskRow): Promise<Pick<Asked, 'waits' | 'replies'>> => {
    try {
      const raised = Date.parse(row.at);
      const agenda = await asks.readAgenda?.(row.id);
      const names = agenda?.agenda.links.tasks ?? [];
      const named =
        names.some(task => of.family.has(task)) || (row.about.kind === 'task' && of.family.has(row.about.ref));
      const alone =
        !named &&
        names.length === 0 &&
        row.about.kind !== 'task' &&
        (of.ferrets.get(row.from ?? '') ?? []).some(({ from, to }) => raised >= from && raised < to);
      if (!named && !alone) return NOTHING;
      const full = row.state === 'open' ? undefined : await asks.show(row.id);
      const closed = full?.closedAt === undefined ? undefined : Date.parse(full.closedAt);
      const answers = (agenda?.agenda.rounds ?? []).flatMap(({ reply }) =>
        reply !== undefined && isOwner(reply.by) ? [Date.parse(reply.at)] : [],
      );
      // An item with no thread, or a Got it that closed one, has its one answer at its end.
      if (
        closed !== undefined &&
        full?.answeredBy !== undefined &&
        isOwner(full.answeredBy) &&
        !answers.some(at => at >= closed - 60_000)
      )
        answers.push(closed);
      const over = row.state !== 'open';
      // An ended item whose end nobody recorded waits no longer than its last answer: what is not known is not drawn as a wait.
      const end = over ? (closed ?? answers.at(-1) ?? raised) : of.whole.to;
      return {
        // A notice only tells: nobody waits for it, but a Got it on one that names the task is the owner's word on the result.
        waits: row.type === 'notice' ? [] : waitsOf(raised, answers, end),
        replies: named && over ? answers.map(at => ({ at })) : [],
      };
    } catch {
      short = true;
      return NOTHING;
    }
  };
  const read = await inEach(near.slice(0, MAX_ITEMS), one);
  return { waits: read.flatMap(({ waits }) => waits), replies: read.flatMap(({ replies }) => replies), short };
}
