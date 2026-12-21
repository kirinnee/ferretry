/**
 * INBOX FIX: a queue stuck behind a screen is fixed by the fix that already exists for that screen.
 *
 * ═══ WHY ═══
 *
 * 17 queues stood stuck behind a dialog or a sign-in in 14 days, the longest 117 hours (design: messages.mdx, Case 2). The
 * detector (`inbox-stuck.ts`) found them and told the lead; nothing fixed why the ferret was not ready.
 *
 * ═══ WHAT IT DOES ═══
 *
 * Once per stuck episode — the sweep's own "unstick" step, which runs once per oldest message — and only when the
 * queue's wait reason is a DIALOG, so the ferret is not ready for a screen that is on it:
 *
 *   - a usage-limit menu: the existing move between allowed logins (`WardenAutoMoveService.relocate`), with
 *     all of its refuse rules (allowed logins only, the same model, the hourly cap, the owner's hold);
 *   - any other screen (a sign-in screen included): the existing dialog clear (`WardenDialogClear`), which keys only a screen a rule fits and never
 *     the same one twice;
 *   - a screen a dead login put up (`login-ended`) is the sweep's own login wave, so nothing is done here.
 *
 * It calls those, it does not copy them, and it types NOTHING: once the ferret is ready Mailbox delivers. A ferret a
 * person holds (a terminal, its own pane, a browser page — `ladderHeld`), a stopped one, and any read that fails are left
 * alone. A fix that was refused, or that did not make the ferret ready, changes nothing: the episode is flagged a sweep
 * later and the lead is told, as before.
 */
import type { AutoMoveSubject } from './auto-move.ts';
import { subjectOf } from './auto-move.ts';
import type { InboxStuckFlag } from './inbox-stuck.ts';
import type { WardenAction, WardenConfig } from './protocol.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';
import type { WatchedDialog } from './dialog-watch.ts';

/** The dialog kinds whose fix is a move to another login: the login is out of usage. (The mover itself holds a ferret on any other dialog, so a sign-in screen is not sent there.) */
const MOVE_KINDS: ReadonlySet<string> = new Set(['usage-limit']);

/** The dialog kind a dead login puts up: the sweep's own login wave moves that ferret. */
const LOGIN_ENDED = 'login-ended';

/** What fixes the screen that holds a queue. */
type InboxFixKind = 'move' | 'clear';

/** Which existing fix a stuck queue gets: none unless the queue waits on a dialog and the ferret shows one. */
export function inboxFixFor(cause: InboxStuckFlag['cause'], dialogKind: string | undefined): InboxFixKind | undefined {
  if (cause !== 'dialog' || dialogKind === undefined || dialogKind === LOGIN_ENDED) return undefined;
  return MOVE_KINDS.has(dialogKind) ? 'move' : 'clear';
}

export interface InboxFixPorts {
  /** The dialog the ferret is parked on, or `undefined` when it shows none or it cannot be read. */
  dialog(sessionId: string): Promise<WatchedDialog | undefined>;
  /** Why a person may hold the screen, or `undefined` when nothing says so: asked before a clear only (the move has its own hold). */
  held(sessionId: string): Promise<string | undefined>;
  /** The existing dialog clear, for this one dialog; `true` when it pressed the keys. */
  clear(watched: WatchedDialog): Promise<boolean>;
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
   * Fixes the screen behind one stuck queue, once for the call. Total: a failure of any port is a skip. Answers the
   * move's action to record, when a move was made or refused.
   */
  async fix(
    flag: Pick<InboxStuckFlag, 'sessionId' | 'messageId' | 'cause'>,
    view: WardenSessionView,
    config: WardenConfig,
    nowMs: number,
  ): Promise<WardenAction | undefined> {
    const { sessionId, messageId } = flag;
    const note = (outcome: string, fix?: InboxFixKind): undefined => {
      this.ports.record('fleet.warden_inbox_fix', {
        sessionId,
        messageId,
        outcome,
        ...(fix === undefined ? {} : { fix }),
      });
      return undefined;
    };
    try {
      if (flag.cause !== 'dialog') return undefined;
      if (view.config.mode !== 'auto' || isTerminalStatus(view.state.status)) return note('skipped_not_live');
      const watched = await this.ports.dialog(sessionId);
      const fix = inboxFixFor(flag.cause, watched?.dialog.kind);
      if (watched === undefined || fix === undefined) return note('skipped_no_known_screen');
      if (fix === 'clear') {
        // Nothing is pressed under a person: a hold that cannot be read is a hold. The move asks its own (`ladderHeld`).
        if ((await this.ports.held(sessionId)) !== undefined) return note('skipped_held', fix);
        note((await this.ports.clear(watched)) ? 'cleared' : 'refused', fix);
        return undefined;
      }
      const subject = subjectOf(view, 'rate_limited');
      if (subject === undefined) return note('skipped_no_login', fix);
      const moved = await this.ports.move(subject, config, nowMs);
      note(moved.away ? 'moved' : 'refused', fix);
      return moved.action;
    } catch {
      note('failed');
      return undefined;
    }
  }
}
