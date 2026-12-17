import {
  type FerretId,
  type ReadHarnessDraft,
  type ReplyDraftReading,
  type ReplyDraftSource,
  SESSION_DRAFT_MAX_CHARS,
} from '@ferretry/core-ferrets/contract';
import type { Redaction } from '@ferretry/kernel/contract';

/** An ask started less than this long ago is shared by every reader of the ferret: N sockets cost one harness ask. */
export const DRAFT_SHARE_MS = 150;
/** An ask still unanswered after this long is left to finish alone, and the next reader starts a fresh one. */
export const DRAFT_ASK_GIVE_UP_MS = 5_000;
/** The schema's bound for a draft id. */
const DRAFT_ID_MAX = 200;

interface SharedAsk {
  readonly startedMs: number;
  readonly answer: Promise<ReplyDraftReading | undefined>;
  settled: boolean;
}

/**
 * THE POLICY OVER A REPLY DRAFT (`docs/reply-streaming.md`), and the only thing that decides what of a draft may leave.
 *
 * - MASK BEFORE YOU CUT. The whole draft is masked by the daemon's redaction, and the trailing characters that could be the
 *   START of a secret value (`RedactionScope.heldBack`: the last 11, more when the matcher sees an anchor) are held back
 *   until more text completes or clears them. They are never sent at the end of a turn: the final message carries them,
 *   masked. A redaction that cannot say what to hold back sends no draft at all.
 * - A draft past `SESSION_DRAFT_MAX_CHARS` is not read through the redaction (masking is bounded too): it is said to be
 *   `tooLong`, and the stream ends it.
 * - One ask per ferret is shared by every reader within {@link DRAFT_SHARE_MS}; a failing read rejects that one answer (a
 *   socket reads it as "no frame this tick").
 */
export class LiveReplyDrafts implements ReplyDraftSource {
  readonly #asks = new Map<FerretId, SharedAsk>();

  constructor(
    private readonly redaction: Pick<Redaction, 'read'>,
    private readonly nowMs: () => number,
  ) {}

  async draft(ferret: FerretId, signal: AbortSignal, read: ReadHarnessDraft): Promise<ReplyDraftReading | undefined> {
    signal.throwIfAborted();
    return await this.#shared(ferret, read).answer;
  }

  #shared(ferret: FerretId, read: ReadHarnessDraft): SharedAsk {
    const now = this.nowMs();
    const held = this.#asks.get(ferret);
    if (held !== undefined) {
      const age = now - held.startedMs;
      if (age < DRAFT_SHARE_MS || (!held.settled && age < DRAFT_ASK_GIVE_UP_MS)) return held;
    }
    const fresh: SharedAsk = { startedMs: now, answer: this.#ask(read), settled: false };
    const settle = (): void => {
      fresh.settled = true;
    };
    fresh.answer.then(settle, settle);
    this.#asks.set(ferret, fresh);
    return fresh;
  }

  async #ask(read: ReadHarnessDraft): Promise<ReplyDraftReading | undefined> {
    const got = await read();
    if (got === undefined || got.text === '' || got.id === '' || got.id.length > DRAFT_ID_MAX) return undefined;
    if (got.text.length > SESSION_DRAFT_MAX_CHARS) return { id: got.id, text: '', tooLong: true };
    const text = await this.redaction.read(scope =>
      scope.heldBack === undefined
        ? undefined
        : scope.text(got.text.slice(0, got.text.length - scope.heldBack(got.text))),
    );
    return text === undefined || text === '' ? undefined : { id: got.id, text };
  }
}
