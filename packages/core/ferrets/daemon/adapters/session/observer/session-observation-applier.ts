import { SessionStateSchema } from '../../../lib/protocol/session.ts';
import type { SerialExecutor } from '../../../lib/ports.ts';
import type { BlockedBoxMemory } from '../../../lib/ferrets/blocked-box.ts';
import { storedRequestOf } from '../../../lib/protocol/session-permission.ts';
import type { ObserverPatch } from '../../../lib/session/observer/observer.ts';
import {
  type QuestionPatch,
  type QuestionStepPolicy,
  questionDocumentPatch,
  questionReceipts,
} from '../../../lib/session/observer/question.ts';
import { observedModelStatePatch, type RuntimePatch } from '../../../lib/session/observer/observed-runtime.ts';
import type { TurnStateChange } from '../../../lib/session/observer/turn.ts';
import type { AnswerLedger } from '../../../lib/session/peers/question.ts';
import { isTurnStatus, limitPatch } from '../../../lib/session/peers/turn.ts';
import type { SessionId } from '../../../lib/session-id.ts';
import { type DaemonStorage, InvalidStateDocumentError } from '../../storage/session-storage.ts';

/** The storage writes a patch is applied through: the same locked path every other writer takes. */
export type ObservationStorage = Pick<DaemonStorage, 'updateState' | 'append'>;

/**
 * Records one turn change: a compare-and-set on `from` under the session's own lock, then the journal
 * line that wakes every open page. Answers whether anything was written.
 *
 * The status is re-read under the lock: a stop that committed after the look has the last word, so a
 * session that is no longer live is never given a turn again (a clear is still recorded).
 */
export async function recordTurnChange(
  storage: ObservationStorage,
  id: SessionId,
  change: TurnStateChange,
  at: string,
  /** Keep the date the last turn changed when the turn is cleared: a pane-less ferret's Agent process card still says it. A tmux ferret's date goes with its turn. */
  keepLastTurnDate = false,
  /**
   * Called (never awaited, never throwing out) once a change that carries the `login-ended` hint was written: the hint
   * that Logins should read the session's login file soon. It sets no status; only that file read decides.
   */
  loginEndedHint?: (id: SessionId) => void,
  /** Told what the look said of the question (held back by text in the box, or not) once the change is written: memory, never stored. */
  blockedBox?: Pick<BlockedBoxMemory, 'note'>,
): Promise<boolean> {
  let written = false;
  await storage.updateState(id, raw => {
    const current = SessionStateSchema.safeParse(raw);
    if (!current.success || current.data.turnState !== change.from) return raw;
    // Re-read under the lock: a stop that committed after the watcher looked has the last word.
    if (change.to !== undefined && !isTurnStatus(current.data.status)) return raw;
    const next: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
    if (change.to === undefined) {
      delete next.turnState;
      if (!keepLastTurnDate) delete next.turnStateAt;
    } else if (change.to !== change.from) {
      // Only a CHANGED turn moves the boundary: a new dialog on the same `needs-input` is not one.
      next.turnState = change.to;
      next.turnStateAt = at;
    }
    if (change.prompt === undefined) delete next.turnPrompt;
    else next.turnPrompt = change.prompt;
    if (change.request === undefined) delete next.permissionRequest;
    // The ordinary shape, whatever the screen added: the file's schema and hash stay as they are.
    else next.permissionRequest = storedRequestOf(change.request).stored;
    if (change.dialog === undefined) delete next.harnessDialog;
    else next.harnessDialog = change.dialog;
    // A session parked on "You've hit your … limit", or whose turn the transcript says ended on it, is rate
    // limited (and released again when it is not), so failover, the Warden and the login's quota see what the
    // pane shows. No option is ever chosen.
    if (current.data.status !== 'awaiting_question') {
      const limit = limitPatch(current.data, change.dialog, Date.parse(at), { limit: change.limit, to: change.to });
      if (limit !== undefined) {
        next.status = limit.status;
        if (limit.quota === undefined) delete next.quota;
        else next.quota = limit.quota;
      }
    }
    written = true;
    return next as typeof raw;
  });
  if (!written) return false;
  blockedBox?.note(id, change.request);
  if (change.loginEndedHint === true) {
    try {
      loginEndedHint?.(id);
    } catch {
      // A hint that cannot be passed on changes nothing: Logins' own health pass reads the file anyway.
    }
  }
  // Journaled, so the event stream wakes every open page at once rather than on its next poll.
  // A new dialog on the same 'needs-input' is its own event: 'turn.state' is a turn boundary, and
  // what reacts to one (the Warden, a notification) must not fire twice for the same boundary.
  await storage.append(id, change.to === change.from ? 'turn.prompt' : 'turn.state', {
    from: change.from ?? null,
    to: change.to ?? null,
    prompt: change.prompt ?? null,
    // The request itself rides the feed, so a page shows the approval card from the event alone.
    permissionRequest: change.request === undefined ? null : storedRequestOf(change.request).stored,
    harnessDialog: change.dialog ?? null,
  });
  return true;
}

/**
 * THE ONE WRITER OF WHAT A SESSION OBSERVER DERIVES.
 *
 * An observer — on this thread or, from stage 3b, on a session worker — holds no storage and writes no
 * file; it answers patches. This applies them through `DaemonStorage`, so the session lock, the index
 * row, the journal and its in-process listeners (the Warden's triggers, `/v1/events`) are exactly the
 * ones every other writer goes through (`docs/design/session-workers.md` §2.4).
 *
 * ONE SESSION'S PATCHES ARE APPLIED ONE AT A TIME, in the order they are handed in, on this applier's
 * own per-session lane — so a question patch handed in before a turn patch lands before it (#689). The
 * lane is the applier's alone: nothing it calls re-enters it, and storage keeps its own lower lane.
 *
 * A QUESTION PATCH IS APPLIED UNDER THE SESSION'S ANSWER KEY, which every caller holds (`runIfIdle`): no
 * answer drive and no other writer of the answer ledger runs meanwhile, so the ledger this reads is the
 * ledger it appends to — the same read-modify-write argument `FileAnswerLedger` makes for the coordinator.
 */
export class SessionObservationApplier {
  constructor(
    private readonly storage: ObservationStorage,
    private readonly answers: Pick<AnswerLedger, 'all' | 'append'>,
    private readonly serial: SerialExecutor,
    /** The question part's foreign behaviour, the same one the observer folds through (handed in by the host). */
    private readonly questions: QuestionStepPolicy,
    /** Whether a ferret keeps the date of its last turn when its turn is cleared (a pane-less one does; a tmux one never has). */
    private readonly keepsLastTurnDate: (id: SessionId) => boolean = () => false,
    /** Passes a `login-ended` dialog on to Logins (`LoginKind.hintEnded` of the ferret's login); absent: no hint is passed. */
    private readonly loginEndedHint?: (id: SessionId) => void,
    /** What the last recorded look said of a question held back by text in the box: memory the served prompt reads. */
    private readonly blockedBox?: Pick<BlockedBoxMemory, 'note'>,
  ) {}

  /** Applies one patch; answers whether the state document was written. */
  async apply(id: SessionId, patch: ObserverPatch, at: string): Promise<boolean> {
    return await this.serial.run(id, async () => {
      if (patch.kind === 'turn')
        return await recordTurnChange(
          this.storage,
          id,
          patch.change,
          at,
          this.keepsLastTurnDate(id),
          this.loginEndedHint,
          this.blockedBox,
        );
      if (patch.kind === 'runtime') return await this.runtime(id, patch);
      return await this.question(id, patch);
    });
  }

  /**
   * The model the harness reported, merged into the document under the lock and only when something changed:
   * it is decided against the document as it is NOW, so a worker's copy one write behind cannot undo a newer one.
   */
  private async runtime(id: SessionId, patch: RuntimePatch): Promise<boolean> {
    let written = false;
    try {
      await this.storage.updateState(id, raw => {
        const verified = SessionStateSchema.safeParse(raw);
        if (!verified.success) return raw;
        const decided = observedModelStatePatch(verified.data, patch.observed);
        if (Object.keys(decided).length === 0) return raw;
        written = true;
        return { ...(raw as Record<string, unknown>), ...decided } as typeof raw;
      });
    } catch (error) {
      if (error instanceof InvalidStateDocumentError) return false;
      throw error;
    }
    return written;
  }

  /**
   * The receipts reconciliation settled are appended first — only those the ledger, read now, still owes:
   * a worker's look can be one append behind an answer drive that has since settled the same receipt
   * itself ({@link questionReceipts}). Then, when the look implied a change, the state patch is
   * RE-DECIDED against the document under the lock, from the receipts as they now stand — a lifecycle
   * stop that committed after the look must not have its `kill_failed` resurrected as `awaiting_question`.
   */
  private async question(id: SessionId, patch: QuestionPatch): Promise<boolean> {
    const receipts = questionReceipts(patch, await this.answers.all(id));
    for (const settlement of receipts.settlements) await this.answers.append(id, settlement);
    if (!patch.writes) return false;
    const decidedFrom = { ...patch, records: receipts.records };
    let written = false;
    try {
      await this.storage.updateState(id, raw => {
        const verified = SessionStateSchema.safeParse(raw);
        if (!verified.success) return raw;
        const decided = questionDocumentPatch(verified.data, decidedFrom, this.questions);
        if (decided === undefined) return raw;
        const next: Record<string, unknown> = { ...(raw as Record<string, unknown>), ...decided.fields };
        for (const field of decided.removals) delete next[field];
        written = true;
        return next as typeof raw;
      });
    } catch (error) {
      // A document the schema refuses is damaged: storage refuses to read it, and nothing is written over it.
      if (error instanceof InvalidStateDocumentError) return false;
      throw error;
    }
    return written;
  }
}
