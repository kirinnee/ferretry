import { milliseconds } from '@ferretry/std';
import type { JobsPort, Log } from '../contract/ports.ts';
import { checkCursorAdvanced, type StateCheckCursor, type StateCheckPage } from './state/state-port.ts';

/** How many collection members one slice looks at: the Pacer measures the real slice and spaces the next one. */
const STATE_CHECK_PAGE = 64;

/** One plugin's side of the check: the handle's `checkPage`, named for the log. */
export interface StateCheckTarget {
  readonly revalidateIoDamage?: () => Promise<void>;
  readonly plugin: string;
  readonly checkPage: (cursor: StateCheckCursor | undefined, limit: number) => Promise<StateCheckPage>;
  /** How many members the walk will look at: asked once, before the first page, for the doctor's "N of M". */
  readonly countMembers?: () => Promise<number>;
}

/** What a plugin's state handle may offer the check: each part is optional. */
export type StateCheckHandle = Partial<Pick<StateCheckTarget, 'checkPage' | 'countMembers' | 'revalidateIoDamage'>>;

/** How far the walk is, for the doctor. `total` is absent until it has been counted. */
export interface StateCheckProgress {
  readonly checked: number;
  readonly total: number | undefined;
  readonly finished: boolean;
  /** The plugins whose walk stopped on an error (said once each; the rest of their members wait for a read). */
  readonly stopped: readonly string[];
}

/**
 * The check boot no longer makes (CORE-70): every member of every collection of every plugin, a page at a time, started
 * after the daemon listens and paced as a background job. Each `step` is one slice (one page of one plugin); the
 * caller runs `step` again while it answers `more`. A page that leaves its plugin's cursor where it was ends that
 * plugin's walk (a cursor that does not advance never spins; a page that WAITS for a journal's upgrade is retried instead), and a plugin that throws is skipped, said once.
 */
export class StateCheck {
  private at = 0;
  private cursor: StateCheckCursor | undefined;
  private checked = 0;
  private total: number | undefined;
  private done = false;
  private readonly failed: string[] = [];

  /** How far the walk is: what the doctor says while it runs and after a plugin's walk stopped. */
  progress(): StateCheckProgress {
    return { checked: this.checked, total: this.total, finished: this.done, stopped: this.failed };
  }

  constructor(
    private readonly targets: readonly StateCheckTarget[],
    private readonly log: Log,
    private readonly page: number = STATE_CHECK_PAGE,
  ) {}

  /** Looks at one page. True while there is more to look at. */
  async step(): Promise<boolean> {
    if (this.total === undefined) await this.count();
    const target = this.targets[this.at];
    if (target === undefined) {
      this.done = true;
      return false;
    }
    let next: StateCheckCursor | undefined;
    let waiting = false;
    try {
      const result = await target.checkPage(this.cursor, this.page);
      this.checked += result.checked;
      next = result.next;
      waiting = result.waiting === true;
    } catch (error) {
      this.failed.push(target.plugin);
      this.log.warn('the background state check of a plugin stopped', {
        plugin: target.plugin,
        error: error instanceof Error ? error.message.slice(0, 200) : 'failed',
      });
    }
    // A page that waits for another journal's upgrade is "retry later", not "no progress": the cursor and the plugin
    // stay, and the next run (spaced by the Pacer; a waiting page does no I/O, its names are in the cursor) tries again.
    if (waiting && next !== undefined) this.cursor = next;
    else if (next !== undefined && checkCursorAdvanced(this.cursor, next)) this.cursor = next;
    else {
      this.at += 1;
      this.cursor = undefined;
    }
    if (this.at < this.targets.length) return true;
    this.done = true;
    this.log.info('the background state check finished', { plugins: this.targets.length, members: this.checked });
    return false;
  }

  /** The members to walk, counted once (a plugin that cannot be counted adds none: the count is a progress figure only). */
  private async count(): Promise<void> {
    let total = 0;
    for (const target of this.targets) total += (await target.countMembers?.().catch(() => 0)) ?? 0;
    this.total = total;
  }
}

/** The check's targets: every plugin whose state handle can walk its members, in start order. */
export function stateCheckTargets(
  handles: Iterable<readonly [string, StateCheckHandle | undefined]>,
): StateCheckTarget[] {
  const targets: StateCheckTarget[] = [];
  for (const [plugin, handle] of handles) {
    if (handle?.checkPage === undefined) continue;
    targets.push({
      plugin,
      checkPage: handle.checkPage,
      ...(handle.countMembers === undefined ? {} : { countMembers: handle.countMembers }),
    });
  }
  return targets;
}

/** The kernel's paced `state-check` job: one page per run; the Pacer spaces the runs, and a fire while one runs queues exactly one more. */
function addStateCheckJob(jobs: JobsPort, check: StateCheck): void {
  jobs.add({
    id: 'state-check',
    schedule: { onceAfterStart: true },
    lane: 'worker',
    run: async () => {
      if (await check.step()) jobs.kick('state-check');
    },
  });
}

/** What `fy doctor` says about the walk: how far it is while it runs, and a plugin whose walk stopped on an error. */
function stateCheckLines(
  check: StateCheck | undefined,
): readonly { plugin: 'kernel'; state: 'warn'; detail: string }[] {
  const progress = check?.progress();
  if (progress === undefined) return [];
  const lines = progress.stopped.map(plugin => ({
    plugin: 'kernel' as const,
    state: 'warn' as const,
    detail: `state check: the walk of ${plugin} stopped on an error, so its remaining members are looked at only when they are read`,
  }));
  if (!progress.finished)
    lines.push({
      plugin: 'kernel',
      state: 'warn',
      detail:
        progress.total === undefined
          ? 'state check: starting; collection members are looked at when they are read until it has gone through them'
          : `state check: ${String(progress.checked)} of ${String(progress.total)} members looked at so far; the rest are looked at when they are read`,
    });
  return lines;
}

/** The background check as the host holds it: the doctor's lines now, and `start` (after listen) arms the job with every plugin's state handle. */
export function wireStateCheck(jobs: JobsPort, log: Log) {
  let run: StateCheck | undefined;
  return {
    lines: () => stateCheckLines(run),
    start(handles: Parameters<typeof stateCheckTargets>[0]): void {
      const all = [...handles];
      run = new StateCheck(stateCheckTargets(all), log);
      addStateCheckJob(jobs, run);
      const recover = all.flatMap(([, handle]) =>
        handle?.revalidateIoDamage === undefined ? [] : [handle.revalidateIoDamage],
      );
      let at = 0;
      // Kernel-owned: plugin jobs and routes are paused precisely when this recovery is needed.
      // One plugin, one bounded document per tick; a standing fault never creates a busy loop.
      jobs.add({
        id: 'state-revalidate',
        schedule: { every: milliseconds(1000) },
        lane: 'worker',
        run: async () => {
          await recover[at++ % recover.length]?.();
        },
      });
    },
  };
}
