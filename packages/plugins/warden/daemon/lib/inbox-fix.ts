/**
 * INBOX FIX: a queue stuck behind a usage-limit menu is fixed by the move that already exists for it.
 *
 * ═══ WHY ═══
 *
 * 17 queues stood stuck behind a dialog or a sign-in in 14 days, the longest 117 hours (design: messages.mdx, Case 2). The
 * detector (`inbox-stuck.ts`) found them and told the lead; nothing fixed why the ferret was not ready.
 *
 * ═══ WHAT IT DOES ═══
 *
 * Once per stuck episode — the sweep's own "unstick" step, which runs once per oldest message — and only when the
 * queue's wait reason is a DIALOG and the screen on the ferret is a usage-limit menu: the existing move between allowed
 * logins (`WardenAutoMoveService.relocate`), with all of its refuse rules (allowed logins only, the same model, the
 * hourly cap, the owner's hold, the move approval).
 *
 * It calls that move, it does not copy it, and it types NOTHING: once the ferret is ready Mailbox delivers. Every
 * other screen is left to what already handles it (the regular dialog look runs the dialog clear on every auto ferret
 * each tick; a dead login is the sweep's own login wave). A stopped or interactive ferret, a screen that cannot be
 * read and a move that was refused change nothing: the episode is flagged a sweep later and the lead is told, as before.
 */
import type { AutoMoveSubject } from './auto-move.ts';
import { subjectOf } from './auto-move.ts';
import type { InboxStuckFlag } from './inbox-stuck.ts';
import type { WardenAction, WardenConfig } from './protocol.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';
import type { WatchedDialog } from './dialog-watch.ts';

/** The one dialog kind this fixes: the login is out of usage, so the fix is a move to another login. */
const USAGE_LIMIT = 'usage-limit';

export interface InboxFixPorts {
  /** The dialog the ferret is parked on, or `undefined` when it shows none or it cannot be read. */
  dialog(sessionId: string): Promise<WatchedDialog | undefined>;
  /** The existing move: `away` is true when the ferret is off the login that holds it. */
  move(
    subject: AutoMoveSubject,
    config: WardenConfig,
    nowMs: number,
  ): Promise<{ readonly action?: WardenAction; readonly away: boolean }>;
  record(type: string, data: Readonly<Record<string, string>>): void;
}

export class WardenInboxFix {
  constructor(private readonly ports: InboxFixPorts) {}

  /**
   * Moves the ferret behind one stuck queue, once for the call. Total: a failure of any port is a skip. Answers the
   * move's action to record, when a move was made or refused.
   */
  async fix(
    flag: Pick<InboxStuckFlag, 'sessionId' | 'messageId' | 'cause'>,
    view: WardenSessionView,
    config: WardenConfig,
    nowMs: number,
  ): Promise<WardenAction | undefined> {
    const { sessionId, messageId } = flag;
    const note = (outcome: string): undefined => {
      this.ports.record('fleet.warden_inbox_fix', { sessionId, messageId, outcome });
      return undefined;
    };
    try {
      if (flag.cause !== 'dialog') return undefined;
      if (view.config.mode !== 'auto' || isTerminalStatus(view.state.status)) return note('skipped_not_live');
      const watched = await this.ports.dialog(sessionId);
      if (watched?.dialog.kind !== USAGE_LIMIT) return note('skipped_no_known_screen');
      const subject = subjectOf(view, 'rate_limited');
      if (subject === undefined) return note('skipped_no_login');
      const moved = await this.ports.move(subject, config, nowMs);
      note(moved.away ? 'moved' : 'refused');
      return moved.action;
    } catch {
      note('failed');
      return undefined;
    }
  }
}
