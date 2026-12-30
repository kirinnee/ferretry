import type { AnswerFlags } from './answer.ts';

/** Options every agenda command accepts. */
export interface AgendaCommandOptions {
  /** Target another session's board; defaults to the session the command runs inside. */
  readonly session?: string;
  /** Emit the protocol payload verbatim instead of the human rendering. */
  readonly json?: boolean;
}

/** Flags of `add`: the item is the file. */
export interface AgendaAddOptions {
  readonly file?: string;
  /** `--new`: this is a different question from a near open item; needs `--reason`. */
  readonly newItem?: boolean;
  readonly sameAs?: string;
  /** `--reason`: why it is different (with `--new`). */
  readonly reason?: string;
}

/** Flags that resolve an item. */
export interface AgendaResolveOptions extends AgendaCommandOptions, AnswerFlags {
  readonly note?: string;
  /** `done --reason`: why a question the owner has not answered is closed (recorded as the note). */
  readonly reason?: string;
  /** `done --result`: what came out; the item becomes this and a Got it. */
  readonly result?: string;
  /** `done --result --ack`: it could not be done, so the owner has to see it and press Got it. */
  readonly ack?: boolean;
  /** `done --result --no-ack`: the result of what they decided, in words too: nothing to press. */
  readonly noAck?: boolean;
}

/** Flags that snooze an item: exactly one of them. */
export interface AgendaSnoozeOptions extends AgendaCommandOptions {
  /** `--for`: how long, as typed ("4h", "90m", "1d"). */
  readonly for?: string;
  /** `--until`: when it comes back, as typed (ISO, "in 3h", "17:00"). */
  readonly until?: string;
}

/** Flags of `put`: the file, and the fields left as they were that still hold. */
export interface AgendaPutOptions extends AgendaCommandOptions {
  readonly file?: string;
  /** `--still-true premise,context`: names the unchanged fields that still hold; never "all". */
  readonly stillTrue?: string;
}
