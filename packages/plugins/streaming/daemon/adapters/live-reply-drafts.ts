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
/** An ask still unanswered after this long is aborted and given up; the next reader starts a fresh one. */
export const DRAFT_ASK_GIVE_UP_MS = 5_000;
/** A ferret nobody has asked about for this long is forgotten (its last masked draft goes with it). */
export const DRAFT_IDLE_FORGET_MS = 60_000;
/** The schema's bound for a draft id. */
const DRAFT_ID_MAX = 200;

/** The harness's turn for the block, when it said one the schema can carry (1 to `DRAFT_ID_MAX` characters): otherwise none. */
const turnOf = (got: { readonly turn?: string }): { readonly turn?: string } =>
  got.turn === undefined || got.turn === '' || got.turn.length > DRAFT_ID_MAX ? {} : { turn: got.turn };

/** One harness ask, owned by the source: its own abort, the readers still waiting on it, and when it was last wanted. */
interface SharedAsk {
  readonly startedMs: number;
  readonly answer: Promise<ReplyDraftReading | undefined>;
  readonly abort: AbortController;
  settled: boolean;
  /** Readers whose own signal has not fired and who have not yet got the answer. */
  wanting: number;
  lastWantedMs: number;
}

/**
 * THE POLICY OVER A REPLY DRAFT (`docs/reply-streaming.md`), and the only thing that decides what of a draft may leave.
 *
 * - MASK BEFORE YOU CUT. The whole draft is masked by the daemon's redaction, and only then are the trailing characters that
 *   could be the START of a secret value (`RedactionScope.heldBack`, asked of the MASKED text: the last 11, more when the
 *   matcher sees an anchor) held back until more text completes or clears them. Cutting the raw text first would leave a
 *   value that ends exactly on the tick minus its last 11 characters, which no whole-value mask recognises. Held characters
 *   are never sent at the end of a turn: the final message carries them, masked. A redaction that cannot say what to hold
 *   back sends no draft at all.
 * - A draft past `SESSION_DRAFT_MAX_CHARS` is not read through the redaction (masking is bounded too): it is said to be
 *   `tooLong`, and the stream ends it.
 * - ONE ASK PER FERRET, never two in flight. It is shared by every reader within {@link DRAFT_SHARE_MS} and runs under its
 *   OWN abort (no reader's socket owns it): it is aborted when it is given up after {@link DRAFT_ASK_GIVE_UP_MS} and when
 *   no reader still waits on it. A failing read rejects that one answer (a socket reads it as "no frame this tick").
 * - A ferret asked about by nobody for {@link DRAFT_IDLE_FORGET_MS} is forgotten, so the table does not grow with every
 *   ferret ever streamed.
 */
export class LiveReplyDrafts implements ReplyDraftSource {
  readonly #asks = new Map<FerretId, SharedAsk>();

  constructor(
    private readonly redaction: Pick<Redaction, 'read'>,
    private readonly nowMs: () => number,
  ) {}

  /** How many ferrets the source still remembers an ask for (the table is pruned, so it follows the ferrets being read). */
  get tracked(): number {
    return this.#asks.size;
  }

  async draft(ferret: FerretId, signal: AbortSignal, read: ReadHarnessDraft): Promise<ReplyDraftReading | undefined> {
    signal.throwIfAborted();
    const now = this.nowMs();
    this.#forgetIdle(now);
    const ask = this.#shared(ferret, now, read);
    ask.wanting += 1;
    ask.lastWantedMs = now;
    let wanted = true;
    // Once per reader, the moment it stops waiting (answered, or its own stream closed): an ask nobody waits on any more is
    // not left running for sockets that have gone.
    const release = (): void => {
      if (!wanted) return;
      wanted = false;
      ask.wanting -= 1;
      if (ask.wanting === 0 && !ask.settled) ask.abort.abort(new Error('no reader wants this draft ask any more'));
    };
    return await this.#waitFor(ask, signal, release);
  }

  /**
   * The answer, or a rejection the moment THIS reader's own stream closes (the ask carries on for the others) or the ask
   * is aborted (given up): a reader never waits on a harness read that was abandoned.
   */
  #waitFor(ask: SharedAsk, signal: AbortSignal, release: () => void): Promise<ReplyDraftReading | undefined> {
    return new Promise((resolve, reject) => {
      const own = (): void => {
        reject(signal.reason);
        release();
      };
      const given = (): void => reject(ask.abort.signal.reason);
      signal.addEventListener('abort', own, { once: true });
      ask.abort.signal.addEventListener('abort', given, { once: true });
      ask.answer.then(resolve, reject).finally(() => {
        release();
        signal.removeEventListener('abort', own);
        ask.abort.signal.removeEventListener('abort', given);
      });
    });
  }

  #shared(ferret: FerretId, now: number, read: ReadHarnessDraft): SharedAsk {
    const held = this.#asks.get(ferret);
    if (held !== undefined) {
      const age = now - held.startedMs;
      const usable = !held.abort.signal.aborted;
      if (usable && (age < DRAFT_SHARE_MS || (!held.settled && age < DRAFT_ASK_GIVE_UP_MS))) return held;
      // Given up: aborted, so a hung harness read never stacks a second one behind it.
      if (!held.settled) held.abort.abort(new Error('the draft ask was given up'));
    }
    const abort = new AbortController();
    const fresh: SharedAsk = {
      startedMs: now,
      abort,
      answer: this.#ask(read, abort.signal),
      settled: false,
      wanting: 0,
      lastWantedMs: now,
    };
    const settle = (): void => {
      fresh.settled = true;
    };
    fresh.answer.then(settle, settle);
    this.#asks.set(ferret, fresh);
    return fresh;
  }

  #forgetIdle(now: number): void {
    for (const [ferret, ask] of this.#asks)
      if (
        (ask.settled || ask.abort.signal.aborted) &&
        ask.wanting === 0 &&
        now - ask.lastWantedMs >= DRAFT_IDLE_FORGET_MS
      )
        this.#asks.delete(ferret);
  }

  async #ask(read: ReadHarnessDraft, signal: AbortSignal): Promise<ReplyDraftReading | undefined> {
    const got = await read(signal);
    if (got === undefined || got.text === '' || got.id === '' || got.id.length > DRAFT_ID_MAX) return undefined;
    if (got.text.length > SESSION_DRAFT_MAX_CHARS) return { id: got.id, ...turnOf(got), text: '', tooLong: true };
    const text = await this.redaction.read(scope => {
      if (scope.heldBack === undefined) return undefined;
      const masked = scope.text(got.text);
      return masked.slice(0, masked.length - scope.heldBack(masked));
    });
    return text === undefined || text === '' ? undefined : { id: got.id, ...turnOf(got), text };
  }
}
