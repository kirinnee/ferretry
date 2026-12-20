/** Ports shared by protocol drafts, send/stop and the Codex tail. Types only; the link owns I/O. */
import type { FerretId } from '@ferretry/kernel/contract';
import type { CodexLink } from './link.ts';

/** One agent-message item: `id` is `${threadId}:${itemId}`, stable as its deltas grow. */
export interface CodexProtocolDraft {
  readonly id: string;
  readonly threadId: string;
  readonly itemId: string;
  readonly turnId: string;
  readonly text: string;
}

/** A completed item/turn or a reconnect ends a draft; a gap's missing deltas must never be appended later. */
export interface CodexProtocolDraftEnd {
  readonly draft: CodexProtocolDraft;
  readonly reason: 'completed' | 'turn-ended' | 'gap';
}

/** The launch's proved thread, its link and its current immutable view; never a TUI side thread. */
export interface CodexProtocolThread<Event, View> {
  readonly threadId: string;
  readonly link: CodexLink<Event>;
  /** Read afresh before sending/stopping; a reconnect invalidates the old turn/status. */
  view(): View;
}

/** Shared connection ownership: typed/unproved launches return undefined; release/close stop only our proxies. */
export interface CodexProtocolThreads<Event, View> {
  thread(ferret: FerretId, signal: AbortSignal): Promise<CodexProtocolThread<Event, View> | undefined>;
  release(ferret: FerretId): Promise<void>;
  close(): Promise<void>;
}

/** Text for this thread; a supplied expected turn must still be active, otherwise answer unavailable. */
export interface CodexProtocolSend {
  readonly text: string;
  readonly expectedTurnId?: string;
}

/** A route that cannot prove a safe operation lets the harness's existing typed path handle it. */
export interface CodexProtocolUnavailable {
  readonly kind: 'unavailable';
  readonly reason: string;
}

/** Idle starts a turn (proved by its id); busy queues for the next turn, or explicitly steers the expected turn. */
export type CodexProtocolSendResult =
  | { readonly kind: 'started'; readonly turnId: string }
  | { readonly kind: 'queued'; readonly submissionId: string }
  | { readonly kind: 'steered'; readonly turnId: string }
  | CodexProtocolUnavailable;

/** Interrupt proof names the view's active turn, never a guessed/latest turn or an idle Escape. */
export type CodexProtocolStopResult =
  | { readonly kind: 'interrupted'; readonly turnId: string }
  | CodexProtocolUnavailable;

/** Per-thread send/stop port: stale expectedTurnId is unavailable; stop uses turn/interrupt with the view's turn id. */
export interface CodexProtocolTurns {
  send(input: CodexProtocolSend): Promise<CodexProtocolSendResult>;
  stop(expectedTurnId: string): Promise<CodexProtocolStopResult>;
}
