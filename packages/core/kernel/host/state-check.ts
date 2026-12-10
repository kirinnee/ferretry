import type { Log } from '../contract/ports.ts';
import { checkCursorAdvanced, type StateCheckCursor, type StateCheckPage } from './state/state-port.ts';

/** How many collection members one slice looks at: the Pacer measures the real slice and spaces the next one. */
const STATE_CHECK_PAGE = 64;

/** One plugin's side of the check: the handle's `checkPage`, named for the log. */
export interface StateCheckTarget {
  readonly plugin: string;
  readonly checkPage: (cursor: StateCheckCursor | undefined, limit: number) => Promise<StateCheckPage>;
  /** How many members the walk will look at: asked once, before the first page, for the doctor's "N of M". */
  readonly countMembers?: () => Promise<number>;
}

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
 * plugin's walk (a cursor that does not advance never spins), and a plugin that throws is skipped, said once.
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
    try {
      const result = await target.checkPage(this.cursor, this.page);
      this.checked += result.checked;
      next = result.next;
    } catch (error) {
      this.failed.push(target.plugin);
      this.log.warn('the background state check of a plugin stopped', {
        plugin: target.plugin,
        error: error instanceof Error ? error.message.slice(0, 200) : 'failed',
      });
    }
    if (next !== undefined && checkCursorAdvanced(this.cursor, next)) this.cursor = next;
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
