/**
 * DELIVERING A REOPEN (`board-design.md` §2.9): the task's ferret is told `&F412 was reopened by the owner: …`
 * without anyone telling it separately. The ladder, first rung that takes it:
 *
 * 1. the task's assignee, if it is alive — the line is queued like any owner message;
 * 2. the assignee, if it is stopped or finished but resumable — it is resumed with the line (`fy resume`);
 * 3. the task's owner ferret (the lead), the same two ways;
 * 4. nobody: the task is left orphaned, which the board shows (U5).
 *
 * The ordinary send path makes the alive-or-resume decision, so a reopen and a person's own message to the
 * same ferret can never disagree about it. A send the relaunch refused is HELD for an explicit revive: the
 * ferret still gets it then, but nobody is working the task now, so the next rung is told as well.
 *
 * FILES THE OWNER ATTACHED ("Not good" with a picture) ride the same line to whichever rung takes it: the
 * messenger carries them out of the session they were uploaded to, so the ferret that is told gets them.
 */
import type { BoardReopenAttachments, Task } from '../../../contract/index.ts';
import { effectiveAssignee } from './authority.ts';
import { reopenEffectId } from './effect-ids.ts';
import type { ReopenNotice, ReopenNotifier } from './ports.ts';
import { reopenMessage } from './service.ts';

/** What one delivery attempt did. */
export type ReopenDelivery =
  /** Typed into, or queued behind, a live ferret's turn. */
  | 'delivered'
  /** The ferret was stopped or finished and was resumed with the line as its turn. */
  | 'resumed'
  /** Kept for an explicit revive: the ferret could not be resumed now. */
  | 'held'
  /** There is no such ferret, or the send was refused. */
  | 'absent';

/**
 * Sends one owner message to one ferret, as the ordinary send path would. Never rejects. `key` is the
 * idempotency key: the same reopen delivered twice is typed once. `attachments` go with the message, carried
 * to the ferret's own session first when they were uploaded to another.
 */
export interface ReopenMessenger {
  deliver(ferret: string, message: string, key: string, attachments?: BoardReopenAttachments): Promise<ReopenDelivery>;
}

/** The idempotency key of one reopen: the task and the history event that reopened it. */
export const reopenKey = (notice: Pick<ReopenNotice, 'task' | 'seq'>): string =>
  reopenEffectId(notice.task.id, notice.seq ?? notice.task.history.at(-1)?.seq ?? 0);

/** Who ended up being told, for the diagnostics and the tests. */
export interface ReopenDelivered {
  readonly to: string | null;
  readonly how: ReopenDelivery | 'orphaned';
}

const reached = (how: ReopenDelivery): boolean => how === 'delivered' || how === 'resumed';

export class ReopenDeliveryLadder implements ReopenNotifier {
  /** `ownerMessenger` carries what the owner did (stamped as the owner's); it defaults to `messenger`. */
  constructor(
    private readonly messenger: ReopenMessenger,
    private readonly diagnostics: { warn(message: string): void },
    private readonly ownerMessenger: ReopenMessenger = messenger,
  ) {}

  async reopened(notice: ReopenNotice): Promise<void> {
    await this.deliver(notice);
  }

  /** Walks the ladder and says where the line landed. */
  async deliver(notice: ReopenNotice): Promise<ReopenDelivered> {
    const message = reopenMessage(notice.task, notice.by, notice.reason);
    const messenger = notice.by.kind === 'owner' ? this.ownerMessenger : this.messenger;
    return await walkLadder(
      messenger,
      this.diagnostics,
      rungsOf(notice.task),
      message,
      reopenKey(notice),
      notice.attachments,
    );
  }
}

/** The ferrets a task's news goes to, in order: its assignee, then its owner ferret. */
export const rungsOf = (task: Pick<Task, 'assignee' | 'owner'>): readonly string[] => [
  ...new Set([effectiveAssignee(task), task.owner]),
];

/** Offers `message` to each rung in turn and stops at the first that takes it. */
export const walkLadder = async (
  messenger: ReopenMessenger,
  diagnostics: { warn(message: string): void },
  rungs: readonly string[],
  message: string,
  key: string,
  attachments?: BoardReopenAttachments,
): Promise<ReopenDelivered> => {
  let last: ReopenDelivered = { to: null, how: 'orphaned' };
  for (const ferret of rungs) {
    const how = await messenger.deliver(ferret, message, key, attachments);
    if (reached(how)) return { to: ferret, how };
    if (how === 'held' && last.to === null) last = { to: ferret, how };
  }
  diagnostics.warn(
    last.to === null
      ? `${message} reached no ferret: the task's assignee and owner are gone, so it is orphaned`
      : `${message} is held for ${last.to}'s next revive: no ferret on the task could be resumed now`,
  );
  return last;
};
