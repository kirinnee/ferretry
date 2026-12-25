/**
 * WHAT GITHUB SAID ABOUT THE THINGS SNOOZED TASKS WAIT FOR: a pull request a snooze names need not be linked to any task, so nothing else
 * asks about it. The watcher adds {@link wants} to what it asks and hands every answer to {@link learn}; the snooze keeper reads it back.
 *
 * Kept in memory only: after a restart nothing is known, which reads as "not yet", and the first poll asks again. An answer that never
 * comes (GitHub cannot be reached, a repository this computer may not read) therefore keeps a task asleep and never wakes it.
 */
import type { Task } from '../../../contract/index.ts';
import type { SnoozeFacts } from '../work/snooze.ts';
import { prKey, repoKey } from './plan.ts';
import type { RepositoryAnswer } from './query.ts';
import type { ProjectRemote } from './unfiled.ts';

type PrState = NonNullable<ReturnType<SnoozeFacts['pr']>>;
type Releases = NonNullable<ReturnType<SnoozeFacts['releases']>>;

/** One thing to ask a repository: a pull request, or its releases. */
export type SnoozeWant = { readonly repo: string } & ({ readonly number: number } | { readonly releases: true });

export class SnoozeSeen {
  private readonly prs = new Map<string, PrState>();
  private readonly releases = new Map<string, Releases>();
  /** Each project's own repository, as the watcher last read it. */
  private own = new Map<string, string>();

  /** What these tasks' snoozes ask of GitHub. What no snooze names any more is forgotten. */
  wants(tasks: readonly Task[], projects: readonly ProjectRemote[]): readonly SnoozeWant[] {
    this.own = new Map(projects.flatMap(each => (each.repo === null ? [] : [[each.id, each.repo] as const])));
    const wants = tasks.flatMap(task =>
      (task.work.snooze?.ends ?? []).flatMap((end): readonly SnoozeWant[] => {
        if (end.kind === 'merged') return [{ repo: end.repo, number: end.number }];
        const repo = end.kind === 'release' ? (end.repo ?? this.own.get(task.projectId)) : undefined;
        return repo === undefined ? [] : [{ repo, releases: true }];
      }),
    );
    const named = new Set(wants.map(want => ('number' in want ? prKey(want.repo, want.number) : repoKey(want.repo))));
    for (const known of [this.prs, this.releases])
      for (const key of known.keys()) if (!named.has(key)) known.delete(key);
    return wants;
  }

  /** The wants nobody has an answer for yet: their repository is asked at once, not when its turn comes. */
  unknown(wants: readonly SnoozeWant[]): readonly SnoozeWant[] {
    return wants.filter(want =>
      'number' in want ? !this.prs.has(prKey(want.repo, want.number)) : !this.releases.has(repoKey(want.repo)),
    );
  }

  learn(repo: string, answer: RepositoryAnswer): void {
    for (const pr of answer.prs.values()) this.prs.set(prKey(repo, pr.number), pr.observation.state);
    if (answer.releases !== null) this.releases.set(repoKey(repo), answer.releases);
  }

  /** What a snooze of this task is judged by. */
  factsFor(task: Pick<Task, 'projectId'>): Pick<SnoozeFacts, 'pr' | 'releases'> {
    return {
      pr: (repo, number) => this.prs.get(prKey(repo, number)),
      releases: named => {
        const repo = named ?? this.own.get(task.projectId);
        return repo === undefined ? undefined : this.releases.get(repoKey(repo));
      },
    };
  }
}
