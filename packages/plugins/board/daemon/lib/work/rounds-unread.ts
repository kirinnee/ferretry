/**
 * A START THAT NOBODY CAN JUDGE. Before the board starts anything it reads who has questions open, which runs there were, who would build, what was
 * spent. What cannot be read starts nothing, so while Loops is off or one agenda item is damaged every approved task waits, and their ferrets were told
 * that the board starts them. That is no trouble of one task: it is told ONCE for all of them, after it stood for a day without a break.
 */
import type { Instant } from '@ferretry/std';
import type { TaskId } from '../../../contract/index.ts';
import type { RoundsWait } from './rounds-plan.ts';
import { TELL_AFTER_MS } from './rounds-step.ts';

export interface UnreadKept {
  readonly since: Instant;
  readonly told?: true | undefined;
}

export interface RoundsUnreadPorts {
  readonly now: () => Instant;
  readonly kept: () => Promise<UnreadKept | undefined>;
  readonly keep: (unread: UnreadKept | undefined) => Promise<void>;
  readonly ask: (tasks: readonly TaskId[], reasons: readonly string[], since: Instant) => Promise<void>;
  readonly close: (since: Instant) => Promise<void>;
}

/** The most reasons the item gives: more than a few at once are one trouble anyway. */
const REASONS = 3;

export class RoundsUnread {
  constructor(private readonly ports: RoundsUnreadPorts) {}

  async look(waits: readonly RoundsWait[]): Promise<void> {
    const unread = waits.filter(each => each.unread === true);
    const kept = await this.ports.kept();
    if (unread.length === 0) {
      if (kept === undefined) return;
      // The item first: a crash between the two finds it again under the time that is still kept.
      if (kept.told === true) await this.ports.close(kept.since);
      await this.ports.keep(undefined);
      return;
    }
    const now = this.ports.now();
    if (kept === undefined) return await this.ports.keep({ since: now });
    if (kept.told === true || Date.parse(now) - Date.parse(kept.since) < TELL_AFTER_MS) return;
    const reasons = [...new Set(unread.map(each => each.why))].slice(0, REASONS);
    await this.ports.ask(
      unread.map(each => each.task),
      reasons,
      kept.since,
    );
    await this.ports.keep({ since: kept.since, told: true });
  }
}
