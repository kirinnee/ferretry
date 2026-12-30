import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { BoardTaskFacts, BoardTasksApi } from '../../contract/others.ts';
import type { WaitOfferOf, WaitSource } from '../lib/waits.ts';

/** Has this ferret stopped working since then? Its record says when it last changed, so a turn that ended and a new one that began are still seen. */
export function ferretWaits(ferrets: Pick<FerretsApi, 'get' | 'purgeDone'>): WaitSource {
  return {
    offers: async ({ ferret }) => {
      const found = ferret === undefined ? undefined : await ferrets.get(ferret as FerretId);
      if (found === undefined || found.state !== 'working') return [];
      return [
        {
          kind: 'ferret-rests',
          ref: found.id,
          words: `${found.name ?? 'the ferret'} has finished or needs you`,
          short: 'its ferret has finished or needs you',
        },
      ];
    },
    look: async (on, since) => {
      if (on.kind !== 'ferret-rests') return undefined;
      const found = await ferrets.get(on.ref as FerretId);
      if (found === undefined)
        return (await ferrets.purgeDone?.(on.ref as FerretId)) === true
          ? { seen: 'never', said: 'the ferret was deleted.' }
          : undefined;
      const name = found.name ?? 'the ferret';
      if (found.state === 'stopped') return { seen: 'yes', said: `${name} has stopped.` };
      return found.state === 'idle' || Date.parse(found.stateAt) > Date.parse(since)
        ? { seen: 'yes', said: `${name} has finished or needs you.` }
        : { seen: 'not-yet' };
    },
  };
}

/** A task by its title: a person who reads "Later: when …" on a phone does not know its number. */
const TITLE_CUT = 48;
const taskWords = ({ title }: BoardTaskFacts): string =>
  `“${title.length > TITLE_CUT ? `${title.slice(0, TITLE_CUT - 1).trimEnd()}…` : title}”`;
const pullWords = (pull: BoardTaskFacts['links']['prs'][number]): string => `pull request ${String(pull.number)}`;
const isDone = (task: BoardTaskFacts): boolean => task.dropped === null && task.work.stage === 'done';
/** The Board's own ends without a build (its `endedUnbuilt`). */
const UNBUILT_STAGES: ReadonlySet<string> = new Set(['failed', 'dropped', 'superseded']);
const isOver = (task: BoardTaskFacts): boolean => task.dropped !== null || UNBUILT_STAGES.has(task.work.stage);

/** Is this task done, is this pull request merged? What the Board has stored of both: its watcher keeps it up to date, and nothing here asks GitHub. */
export function boardWaits(board: () => BoardTasksApi | undefined): WaitSource {
  const taskOf = async (id: string): Promise<BoardTaskFacts | undefined> => await board()?.card(id);
  return {
    offers: async ({ tasks }) => {
      const offers: WaitOfferOf[] = [];
      const found = await Promise.all(tasks.map(taskOf));
      const open = found.filter(task => task !== undefined && !isOver(task) && !isDone(task)) as BoardTaskFacts[];
      for (const task of open) {
        // Only where there is more than one does a line need to say which.
        const short = open.length === 1 ? 'its task is done' : `&${task.id} is done`;
        offers.push({ kind: 'task-done', ref: task.id, words: `${taskWords(task)} is done`, short });
        for (const pull of task.links.prs)
          if (pull.state === 'open')
            offers.push({
              kind: 'pull-merged',
              ref: `${task.id} ${pull.url}`,
              words: `${pullWords(pull)} is merged`,
              short: `${pullWords(pull)} is merged`,
            });
      }
      return offers;
    },
    look: async on => {
      if (on.kind === 'ferret-rests') return undefined;
      // A pull request is read on the task that names it: `F12 https://…`.
      const [id = '', url] = on.ref.split(' ');
      const task = await taskOf(id);
      if (task === undefined) return undefined;
      if (on.kind === 'task-done') {
        const name = taskWords(task);
        if (isDone(task)) return { seen: 'yes', said: `${name} is done.` };
        return isOver(task) ? { seen: 'never', said: `${name} was ended without being done.` } : { seen: 'not-yet' };
      }
      const pull = task.links.prs.find(each => each.url === url);
      // `unknown`: GitHub has not said yet, which is neither yes nor never.
      if (pull === undefined || pull.state === 'unknown') return undefined;
      if (pull.state === 'merged') return { seen: 'yes', said: `${pullWords(pull)} was merged.` };
      return pull.state === 'closed'
        ? { seen: 'never', said: `${pullWords(pull)} was closed without a merge.` }
        : { seen: 'not-yet' };
    },
  };
}
