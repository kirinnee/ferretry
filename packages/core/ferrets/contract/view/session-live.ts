import { z } from 'zod';
import { InstantSchema, NonNegativeIntegerSchema } from './common.ts';

/**
 * WHAT A WORKING TURN IS DOING RIGHT NOW — the live readout under a conversation.
 *
 * Sent on a session's own `/v1/events` stream as a `live` frame, only to a reader that asked for it
 * (`?live=1`), at most a few times a second and only when something changed. It is NOT a journal
 * event: nothing durable is written, nothing replays it, and a reader that joins late simply gets the
 * next sample. The durable record of a turn is still the transcript.
 *
 * ONE TURN, ONE CLOCK. `turnStartedAt` is the daemon's own `turnStateAt` for the `working` turn the
 * sample belongs to — the same boundary the whose-turn watcher writes — so a reader starts its timer
 * there and attributes these counts to that turn only. Absent means no turn is working: the readout
 * stops.
 *
 * ABSENT IS UNKNOWN, NEVER ZERO. A count is present only when the daemon read one for this turn; a
 * reader shows "—" for a missing one rather than counting up from a zero nobody measured.
 */
export const SessionLiveTokensSourceSchema = z.enum(['pane', 'transcript']);
export type SessionLiveTokensSource = z.infer<typeof SessionLiveTokensSourceSchema>;

/**
 * A CONTEXT COMPACTION, running or just finished — the second thing a `live` frame can carry.
 *
 * CLAUDE CODE REPORTS HOW FAR IT HAS GOT; CODEX DOES NOT. Current Claude Code paints a progress bar with a
 * whole percentage under its `Compacting conversation…` line, and a `↓ 37.4k tokens` figure in the clock's
 * parenthetical. When the daemon read them they ride on the frame as `percent` (0–100, the harness's
 * own reading) and `tokensWritten`. Older Claude Code and Codex paint only a clock, so both are ABSENT
 * and a reader shows a spinner, the clock and the usual duration (`expectedMs`, with the `basis` it came
 * from) — it NEVER derives a percentage of its own, because a made-up bar is a lie about a measurement.
 *
 * Every running compaction also carries FACTS the daemon measured: when it began and the context size it
 * began from.
 *
 * `done` is read back off the transcript (the harness's own boundary record), so it survives a
 * reload and a reconnect for as long as the record is inside the tail the daemon reads. `tokensAfter`
 * is optional because a harness only states the post-compaction context on its NEXT model call.
 */
export const SessionCompactionBasisSchema = z.enum(['history', 'typical']);
export type SessionCompactionBasis = z.infer<typeof SessionCompactionBasisSchema>;

export const FerretCompactionRunningSchema = z.strictObject({
  phase: z.literal('running'),
  /** When the daemon first saw the harness compacting. */
  startedAt: InstantSchema,
  /** The context size the compaction began from, when the transcript stated one. */
  tokensBefore: NonNegativeIntegerSchema.optional(),
  /** How far along the harness itself says it is, whole percent 0–100. Absent when the harness paints no bar. */
  percent: z.number().int().min(0).max(100).optional(),
  /** Tokens the harness says the compaction has written so far (↓). Absent when it paints no counter. */
  tokensWritten: NonNegativeIntegerSchema.optional(),
  /** How long a compaction usually takes here, in milliseconds — shown only when no real percent exists. */
  expectedMs: z.number().int().positive(),
  /** `history`: this daemon's own past compactions. `typical`: no history yet; a fixed prior. */
  basis: SessionCompactionBasisSchema,
});
export type FerretCompactionRunning = z.infer<typeof FerretCompactionRunningSchema>;

export const FerretCompactionDoneSchema = z.strictObject({
  phase: z.literal('done'),
  /** Who asked: the harness's own record says; absent when it did not. */
  trigger: z.enum(['manual', 'auto']).optional(),
  /** When the daemon saw it begin; absent when it only ever saw the end. */
  startedAt: InstantSchema.optional(),
  endedAt: InstantSchema,
  tokensBefore: NonNegativeIntegerSchema.optional(),
  tokensAfter: NonNegativeIntegerSchema.optional(),
});
export type FerretCompactionDone = z.infer<typeof FerretCompactionDoneSchema>;

export const SessionCompactionSchema = z.discriminatedUnion('phase', [
  FerretCompactionRunningSchema,
  FerretCompactionDoneSchema,
]);
export type SessionCompactionState = z.infer<typeof SessionCompactionSchema>;

/** Tokens a finished compaction freed, when both ends are known and the context did shrink. */
export const compactionFreed = (done: FerretCompactionDone): number | undefined =>
  done.tokensBefore === undefined || done.tokensAfter === undefined || done.tokensAfter > done.tokensBefore
    ? undefined
    : done.tokensBefore - done.tokensAfter;

export const FerretLiveActivitySchema = z.strictObject({
  sessionId: z.string().min(1),
  /** When the daemon took this sample. */
  at: InstantSchema,
  /** The working turn's start (`state.turnStateAt`). Absent when no turn is working. */
  turnStartedAt: InstantSchema.optional(),
  /** The harness's own verb off its status line (`Pontificating…`), when the pane showed one. */
  verb: z.string().min(1).max(80).optional(),
  /** Tokens the model has written this turn (↓). Same definition as Analytics' output total. */
  outputTokens: NonNegativeIntegerSchema.optional(),
  /** Tokens sent to the model this turn (↑), cache reads and writes included, as Analytics counts input. */
  inputTokens: NonNegativeIntegerSchema.optional(),
  /** Where `outputTokens` came from: the harness's own live counter, or the transcript's usage records. */
  outputSource: SessionLiveTokensSourceSchema.optional(),
  /** A compaction in progress, or the latest finished one in the transcript tail. */
  compaction: SessionCompactionSchema.optional(),
  /**
   * The runner proves a daemon restart cut this ferret's last turn off, and nothing has been said since: `verb` is its plain
   * sentence. It is shown when no turn is working, because the turn it names is not.
   */
  interrupted: z.literal(true).optional(),
});
export type FerretLiveActivity = z.infer<typeof FerretLiveActivitySchema>;

/** The query value that asks a per-session event stream for `live` frames. */
export const SESSION_LIVE_STREAM_FLAG = '1';

/**
 * The query value (`?transcript=1`) that asks a per-session event stream for `transcript` frames: one
 * each time the session's transcript file changes, so a reader re-reads it at once instead of on its
 * next poll. Nothing in the journal says a transcript grew — a reply's text and tool calls land there
 * with no turn change — so without this a Chat showed each block only when its poll came round.
 */
export const SESSION_TRANSCRIPT_STREAM_FLAG = '1';

/**
 * "This session's transcript just changed." It carries no content: the reader re-reads the transcript
 * through the ordinary conditional read, so this frame can never disagree with it.
 */
export const SessionTranscriptMovedSchema = z.strictObject({
  sessionId: z.string().min(1),
  /** When the daemon heard the change. */
  at: InstantSchema,
});

/** The query value (`?draft=1`) that asks a per-session event stream for `draft` frames (`docs/reply-streaming.md`). */
export const SESSION_DRAFT_STREAM_FLAG = '1';

/**
 * The most characters (UTF-16 code units, JavaScript `length`) one whole reply draft may hold; past it the daemon ends the
 * draft and the final message lands as usual.
 */
export const SESSION_DRAFT_MAX_CHARS = 65_536;

/**
 * The most characters (UTF-16 code units) ONE `draft` frame may carry. A session stream sends a text frame as one sealed
 * record (under 64 KB after JSON-encoding twice: up to ~3 bytes per character for CJK, quotes or newlines) and closes the
 * whole stream on an oversize one, so a longer piece is split by the daemon into consecutive pieces with increasing `from`.
 */
export const SESSION_DRAFT_PIECE_MAX_CHARS = 8_000;

/**
 * THE REPLY A HARNESS IS WRITING RIGHT NOW, before its transcript holds it (`docs/reply-streaming.md`).
 *
 * Sent on a session's own `/v1/events` stream as a `draft` frame, only to a reader that asked (`?draft=1`). Like a `live`
 * frame it is NOT a journal event: nothing durable is written and nothing replays it. The transcript stays the truth —
 * a reader shows a draft only until the transcript's own message covers it.
 *
 * CHARACTERS ARE UTF-16 CODE UNITS (JavaScript `length` and `slice`) in `from` and every cap.
 *
 * DELTAS, NOT RE-READS. `id` is stable for one reply block while it grows. A frame with `text` says "from character
 * `from` on, the draft is `text`": a reader holds `held.slice(0, from) + text`. The first frame a socket gets for an id
 * has `from: 0`; a reader that holds less than `from` characters of that id missed a frame and waits for the next
 * `from: 0`. `end: true` says the draft is over (landed, interrupted or gone) and carries no text. The daemon
 * sends it once for the id it last sent when the harness has no draft, the id changes or the turn stops working.
 *
 * MASK BEFORE YOU CUT. A draft is masked whole by the daemon's redaction, and then any trailing run that could be the
 * start of a secret value is held back until it is complete (at the end it is never sent: the final message carries it,
 * masked): a growing draft is a cut at its tail, and
 * sending the cut first would hand a reader the prefix of a secret before the mask could cover it.
 */
export const SessionReplyDraftSchema = z
  .strictObject({
    sessionId: z.string().min(1),
    /** Stable for one reply block while it grows; the next block gets a new id. */
    id: z.string().min(1).max(200),
    /** The turn this block belongs to, when the harness knows it: every block of one turn shares it, a new turn has a new one. */
    turn: z.string().min(1).max(200).optional(),
    /** The conversation-log head captured before this draft was first sampled, stable for its whole life. */
    after: z.strictObject({ epoch: NonNegativeIntegerSchema, seq: NonNegativeIntegerSchema }).optional(),
    /** When the daemon read this piece. */
    at: InstantSchema,
    /** Where `text` starts in the draft. Present exactly when `text` is. */
    from: NonNegativeIntegerSchema.optional(),
    text: z.string().max(SESSION_DRAFT_PIECE_MAX_CHARS).optional(),
    /** The draft is over; no text rides with it. */
    end: z.literal(true).optional(),
  })
  .refine(d => (d.text === undefined) === (d.from === undefined), { message: 'from and text come together' })
  .refine(d => (d.end === true) !== (d.text !== undefined), { message: 'a draft frame is either a piece or an end' });
export type SessionReplyDraft = z.infer<typeof SessionReplyDraftSchema>;

/** Applies one `draft` piece to what a reader holds for that id: the new text, or `undefined` when the piece cannot apply. */
export const applyDraftPiece = (
  held: string,
  piece: { readonly from: number; readonly text: string },
): string | undefined => (piece.from > held.length ? undefined : held.slice(0, piece.from) + piece.text);
