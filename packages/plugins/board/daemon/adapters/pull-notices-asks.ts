import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { prUrlParts } from '../../contract/index.ts';
import type { NamedPull } from '../lib/notices/service.ts';
import { allRows } from './asks.ts';

const ENTRY = 'pull-notices:';
/** Whether an answer is to one of these items: "Got it" is all they offer, so there is nothing to apply. */
export const isPullNoticeEntry = (entry: string): boolean => entry.startsWith(ENTRY);

/**
 * WHAT THE BOARD READS OF ASKS ABOUT PULL REQUESTS: which of them an open item of a ferret names already. It raises nothing (`left-words.ts`: what is left
 * stands on the task).
 */
export class PullNoticesAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'readAgenda' | 'standingItems'>) {}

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
}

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
