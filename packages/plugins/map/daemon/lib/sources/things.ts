import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { type BoardApi, BoardQuerySchema } from '@ferretry/plugin-board/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import type { TerminalsApi } from '@ferretry/plugin-terminals/contract';
import type { MapLine } from '../line.ts';
import { type MapSource, stepOf } from '../source.ts';
import type { MapTimes } from '../words.ts';

/** What `fy job` runs for the ferret now. */
export const jobSource = (
  terminals: () => Pick<TerminalsApi, 'runningJobs'> | undefined,
  times: MapTimes,
): MapSource => ({
  kind: 'JOB',
  async read({ ferret, own }) {
    const read = terminals()?.runningJobs;
    if (read === undefined) return undefined;
    return {
      kind: 'JOB',
      lines: (await read(ferret)).map(({ id, name, startedAt }) => {
        const at = Date.parse(startedAt);
        const step = stepOf(own, id);
        return {
          key: id,
          id: name,
          name: '',
          state: [`running since ${times.day(at)} ${times.time(at)}`],
          ...(step === undefined ? {} : { next: step }),
        };
      }),
    };
  },
});

/** One pull request, whoever knows it: said once. */
interface Known {
  readonly says: readonly string[];
  /** When that was true, epoch ms. */
  readonly seen?: number;
}

/**
 * The branch the ferret stands on and every pull request Ferretry already knows to be its: those on its tasks, those it follows, and the one the watch
 * holds for its branch. GitHub is not asked, so each says when it was last looked at; one that nobody linked, follows or watches is not here.
 */
export const branchSource = (
  ferrets: Pick<FerretsApi, 'workBranch' | 'workFolder'>,
  board: () => Pick<BoardApi, 'cardsPage' | 'followed'> | undefined,
  pulls: () => Pick<PullsApi, 'seenOfBranch'> | undefined,
  times: MapTimes,
): MapSource => ({
  kind: 'BRANCH',
  async read({ ferret }) {
    const [stands, place] = await Promise.all([ferrets.workBranch?.(ferret), ferrets.workFolder(ferret)]);
    const branch = stands?.state === 'branch' ? stands.branch : undefined;
    const known = new Map<string, Known>();
    const now = board();
    const [tasks, followed, watched] = await Promise.all([
      now?.cardsPage(BoardQuerySchema.parse({ ferret, state: 'open', limit: 100 })),
      now?.followed?.(ferret),
      branch === undefined || place === undefined ? undefined : pulls()?.seenOfBranch?.(place.folder, branch),
    ]);
    for (const task of tasks?.cards ?? [])
      for (const pr of task.links.prs)
        if (pr.mergedAt === null && pr.state !== 'closed')
          known.set(pr.url, {
            says: [pr.draft ? 'draft' : pr.state, `checks ${pr.checks}`, `of ${task.id}`],
            ...(pr.polledAt === null ? {} : { seen: Date.parse(pr.polledAt) }),
          });
    for (const pull of watched ?? [])
      if (!known.has(pull.url))
        known.set(pull.url, {
          says: [pull.draft ? 'draft' : 'open', `checks ${pull.ci}`],
          seen: Date.parse(pull.seenAt),
        });
    for (const url of followed ?? []) if (!known.has(url)) known.set(url, { says: ['you follow it'] });
    const taskBranches = (tasks?.cards ?? []).flatMap(task =>
      task.links.branch === null || task.links.branch === branch
        ? []
        : [{ id: task.links.branch, name: '', state: [`of ${task.id}`] }],
    );
    const lines: MapLine[] = [
      ...(branch === undefined ? [] : [{ id: branch, name: '', state: ['you stand on it'] }]),
      ...taskBranches,
      ...[...known].map(([url, { says, seen }]) => ({
        id: url,
        name: '',
        state: [...says, ...(seen === undefined ? [] : [`as of ${times.day(seen)} ${times.time(seen)}`])],
      })),
    ];
    return { kind: 'BRANCH', lines };
  },
});
