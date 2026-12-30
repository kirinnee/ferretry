import { createHash } from 'node:crypto';
import { ASK_STATES, type AskFull, type AsksApiV2, clipAtWord } from '@ferretry/core-asks/contract/v2';
import { prUrlParts } from '../../contract/index.ts';
import type { NamedPull, OwnerItem } from '../lib/notices/service.ts';
import { lineAsRead } from '../lib/notices/words.ts';
import { allRows, boardKeyOf, entryOfKey } from './asks.ts';

const ENTRY = 'pull-notices:';
/** Whether an answer is to one of these items: "Got it" is all they offer, so there is nothing to apply. */
export const isPullNoticeEntry = (entry: string): boolean => entry.startsWith(ENTRY);

/** How many pull requests an item names. */
const LISTED = 12;
/** Room for the longest name of a repository, twice, and a title. */
const LINE_LENGTH = 700;
/** Quiet: it stands on the agenda and never buzzes a phone. */
const URGENCY = 1;

const entryOf = ({ about, lead }: OwnerItem): string => `${ENTRY}${about}:${lead ?? 'machine'}`;

const wordsOf = ({ about, lines }: OwnerItem) => {
  const count = lines.length === 1 ? 'A pull request' : `${String(lines.length)} pull requests`;
  const waits = lines.length === 1 ? 'waits' : 'wait';
  return about === 'merge'
    ? {
        title: `${count} ${waits} for your merge`,
        why: 'The ferret has done its part, and nobody has merged yet.',
        howToResolve: 'Open the pull request and merge it, or close it. A line goes away by itself.',
      }
    : {
        title: `${count} ${lines.length === 1 ? 'does' : 'do'} not move on`,
        why: 'Their ferrets were told. Each line says what became of it.',
        howToResolve:
          'Open the ferret of the task and ask it to go on, or give the task to another one. A line goes away by itself once it is taken or no longer true.',
      };
};

/**
 * THE ITEMS OF THE OWNER about pull requests: one for each lead whose pull requests wait for the owner's merge, and one for what no ferret took. Each is one
 * standing item that says what is so now, and closes when nothing of it is left. One the owner closed comes back only when a line joins it.
 */
export class PullNoticesAsks {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close' | 'readAgenda' | 'standingItems'>,
  ) {}

  /** `isEarly`: nobody can tell yet whether something is left that no ferret took, so that item stays. */
  async keep(items: readonly OwnerItem[], isEarly: boolean): Promise<void> {
    const wanted = new Set(items.map(entryOf));
    if (isEarly) wanted.add(entryOf({ about: 'nobody', lines: [] }));
    for (const { id } of await allRows(this.asks, { keyPrefix: boardKeyOf(ENTRY), state: ['open'] }))
      if (!wanted.has(entryOfKey((await this.asks.show(id))?.raiseKey ?? '')))
        await this.asks.close(id, { reason: 'source-gone' }, { requestId: `board.pull-notices-close.${id}` });
    for (const item of items) await this.one(item);
  }

  /** The addresses of these pull requests that an open item of this ferret's own names already, or one that is asked with another ferret's open one. */
  async namedBy(ferret: string, pulls: readonly NamedPull[]): Promise<ReadonlySet<string>> {
    const open = await allRows(this.asks, { in: `ferret:${ferret}`, state: ['open'] });
    const standing = await Promise.all(
      ((await this.asks.standingItems?.(ferret)) ?? []).map(async id => await this.asks.show(id)),
    );
    const rows = [...open, ...standing.flatMap(ask => (ask === undefined ? [] : [ask]))];
    const named = new Set<string>();
    for (const { id, about, raisedBy } of rows) {
      if (raisedBy !== 'agent') continue;
      const agenda = (await this.asks.readAgenda?.(id))?.agenda;
      const text = JSON.stringify([await this.asks.show(id), agenda]).replaceAll('\\n', ' ');
      const tasks = [...(agenda?.links.tasks ?? []), ...(about.kind === 'task' ? [about.ref] : [])];
      for (const pull of pulls) if (isNamed({ text, tasks }, pull)) named.add(pull.url);
    }
    return named;
  }

  private async one(item: OwnerItem): Promise<void> {
    const key = boardKeyOf(entryOf(item));
    const [row] = (await this.asks.find({ key, state: [...ASK_STATES], limit: 1 })).rows;
    const latest = row === undefined ? undefined : await this.asks.show(row.id);
    const lines = item.lines.map(each => `- ${clipAtWord(each.line, LINE_LENGTH)}`);
    if (latest !== undefined && latest.state !== 'open' && wasRead(latest, item, lines)) return;
    const hidden = lines.length - LISTED;
    const listed = [...lines.slice(0, LISTED), ...(hidden > 0 ? [`…and ${String(hidden)} more.`] : [])];
    const input = {
      kind: 'notice' as const,
      ...wordsOf(item),
      context: listed.join('\n'),
      raisedBy: 'daemon' as const,
      urgency: URGENCY,
      about: item.lead === undefined ? { kind: 'machine' as const } : { kind: 'ferret' as const, ref: item.lead },
    };
    const mark = createHash('sha256')
      .update(JSON.stringify([key, latest?.id, latest?.state, latest?.version, input]))
      .digest('hex');
    await this.asks.raise(input, {
      requestId: `board.pull-notices.${mark.slice(0, 40)}`,
      raiseKey: key,
      mode: 'standing',
    });
  }
}

/**
 * Whether the owner closed the last one with every line on it, read as `lineAsRead` does: a task with another title, or a ferret with another name, is no
 * new line. One the Board closed itself was read by nobody, and a line that came later is news, also when it
 * says the same: the checks are red once more.
 */
const wasRead = (
  { context, closeReason, closedAt }: AskFull,
  { lines }: OwnerItem,
  said: readonly string[],
): boolean => {
  if (closeReason === 'source-gone' || closedAt === undefined) return false;
  const read = new Set((context ?? '').split('\n').map(lineAsRead));
  return lines
    .slice(0, LISTED)
    .every((line, index) => read.has(lineAsRead(said[index] ?? '')) && Date.parse(line.at) <= Date.parse(closedAt));
};

/** An item of a ferret: all it says, and the tasks it is about. */
interface Said {
  readonly text: string;
  readonly tasks: readonly string[];
}

/**
 * Whether an item asks about this pull request: it has its address, or it says "PR #12" and is about its task or names its repository. The number alone is not
 * enough: another repository has a #12 too, and one that is wrongly left out waits in silence.
 */
const isNamed = ({ text, tasks }: Said, { url, task }: NamedPull): boolean => {
  if (
    text
      .split(url)
      .slice(1)
      .some(rest => !/^\d/u.test(rest))
  )
    return true;
  const parts = prUrlParts(url);
  if (parts === null) return false;
  const repo = parts.repo.replaceAll('.', '\\.');
  const isNumber = new RegExp(`(?:\\bPR|\\bpull request|${repo}) ?#?${String(parts.number)}(?!\\d)`, 'iu').test(text);
  if (!isNumber) return false;
  return (task !== undefined && tasks.includes(task)) || new RegExp(`${repo}(?![\\w-])`, 'iu').test(text);
};
