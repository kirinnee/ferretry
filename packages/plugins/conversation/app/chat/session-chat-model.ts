/** Question gating and the honest labels beside an accepted send. Log record identity comes from the store. */
import type { ChatSession } from './chat-session.ts';
import { TERMINAL_STATUSES } from '@ferretry/app';

export type PendingStatus = 'sending' | 'queued' | 'delivered' | 'error';

/**
 * Is the session — as far as this client AUTHORITATIVELY knows — waiting on an
 * OPEN structured question? True when the daemon's view state says so, either via
 * the `awaiting_question` status OR a `pendingQuestion` object it left in the
 * state. Both come from the session reads, which carry the whole state
 * atomically, so this heals the moment a reconnect or visibility refresh lands
 * even if the live question push flipped neither field.
 *
 * DELIBERATELY NOT derived from the transcript records: the latest question is
 * the last one asked whether or not it was answered, so gating on it would
 * resurrect a form — and block free-text sends — for a session that has already
 * answered and moved on. A terminal session is never awaiting anything, so a
 * stale question is never shown for one.
 */
export const hasOpenQuestion = (view: ChatSession | undefined): boolean => {
  if (!view) return false;
  if (TERMINAL_STATUSES.has(view.state.status)) return false;
  return view.state.status === 'awaiting_question' || Boolean(view.state.pendingQuestion);
};

/**
 * What the optimistic bubble says in each state, and why it stops where it does.
 *
 * `delivered` USED TO BE GREEN AND SAY "delivered". It no longer does, because at
 * that point the only thing that has happened is that the daemon accepted the
 * message and reported a disposition — the app's own belief, not harness proof.
 * That is exactly the class of claim to stop making: a green "delivered" on an
 * HTTP 200 is how a message that never reached the agent gets reported as read.
 * "sent" would assert that keystrokes reached the pane, which is unknown here, so
 * the optimistic row tops out at "accepted — awaiting confirmation" and the
 * durable ledger chip takes over from there. `queued` keeps its wording because
 * that disposition IS the harness's native input queue.
 */
export const PENDING_BADGE: Record<PendingStatus, { readonly label: string; readonly tone: string }> = {
  sending: { label: 'sending', tone: 'border-border bg-surface-2 text-muted' },
  queued: { label: 'queued for next turn', tone: 'border-warn-border bg-warn-bg text-warn' },
  delivered: { label: 'accepted — awaiting confirmation', tone: 'border-warn-border bg-warn-bg text-warn' },
  error: { label: 'failed to send', tone: 'border-err-border bg-err-bg text-err' },
};
