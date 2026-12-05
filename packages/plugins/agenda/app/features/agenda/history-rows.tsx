/**
 * THE TWO ROW SHAPES OF AN ITEM'S CONVERSATION, in the chat's own markup (today's `OwnMessageRow` and
 * `TranscriptTextRow`, `MessageFooter` and `itemWordsReceipt`): the owner's words are a bubble with its time and its
 * receipt mark at the foot; the ferret's are text with its name above and its time below. The chat's rows are
 * Conversation's, so this half keeps its own small copy of their shape — the same classes and the same foot — rather
 * than importing them; the receipt claims only what the item knows (`historyReceipt`).
 */

import { Ban, Check, CheckCheck, CircleHelp, Clock, Pencil } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { clockOfInstant } from '../../shell.ts';
import type { LedgerSendRecord } from '../../lib/transcript.ts';

/** How far the owner's words got, as far as the item knows. */
export interface OwnerWordsReach {
  readonly via: 'transcript' | 'item' | 'device';
  readonly answered: boolean;
  readonly send?: LedgerSendRecord | undefined;
  /** With `via: 'device'`: why the words still wait on this device, and whether the machine said no. */
  readonly outbox?:
    | {
        readonly reason: string | undefined;
        readonly refused: boolean;
        readonly phase?: 'sending' | 'waiting' | 'sent' | undefined;
      }
    | undefined;
}

export interface HistoryReceipt {
  readonly kind:
    | 'read'
    | 'queued'
    | 'delivered'
    | 'answered'
    | 'sending'
    | 'failed'
    | 'cancelled'
    | 'unconfirmed'
    | 'typed'
    | 'held'
    | 'saved';
  readonly name: string;
  readonly detail: string;
}

/** The mark the owner's words carry: the chat's ledger when it recorded the send, else what the item itself says. */
const historyReceipt = (reached: OwnerWordsReach | undefined): HistoryReceipt => {
  const send = reached?.send;
  if (send !== undefined) {
    if (send.fate === 'delivered')
      return reached?.answered === true
        ? { kind: 'answered', name: 'Answered', detail: 'typed into the agent; the agent has replied since' }
        : { kind: 'delivered', name: 'Delivered', detail: 'typed into the agent and submitted' };
    if (send.fate === 'cancelled')
      return { kind: 'cancelled', name: 'Cancelled', detail: 'taken back before the agent took it' };
    if (send.fate === 'timed_out')
      return { kind: 'failed', name: 'Not delivered', detail: 'the machine did not deliver it' };
    if (send.fate === 'unaccounted')
      return { kind: 'unconfirmed', name: 'Unconfirmed', detail: 'it could not be proven either way' };
    // A fate still open: what the ledger says of where the words sit, then the queue, then on its way.
    if (send.typedNotSent === true)
      return { kind: 'typed', name: 'Typed, not sent', detail: 'sitting in the agent’s composer, not submitted' };
    if (send.held === true)
      return { kind: 'held', name: 'Held for revive', detail: 'kept until the session is revived' };
    if (send.fate === 'queued') return { kind: 'queued', name: 'Queued', detail: 'on the machine’s queue' };
    return { kind: 'sending', name: 'Sending', detail: 'on its way' };
  }
  // Still in this device's outbox: the chat's own words for it (send-receipt-model.ts `outboxReceipt`).
  if (reached?.via === 'device') {
    const outbox = reached.outbox;
    if (outbox?.refused === true)
      return {
        kind: 'failed',
        name: 'Not sent',
        detail: outbox.reason ?? 'the machine would not take it; edit or cancel it in the chat',
      };
    // This phone just sent it: the chat's own words (send-receipt-model.ts), not "Saved on this device".
    if (outbox?.phase === 'sending') return { kind: 'sending', name: 'Sending', detail: 'on its way to the machine' };
    if (outbox?.phase === 'sent')
      return { kind: 'queued', name: 'Sent', detail: 'the machine took it; its own record follows' };
    return {
      kind: 'saved',
      name: 'Saved on this device',
      detail: `kept on this device; goes to the machine when it can be reached${outbox?.reason === undefined ? '' : ` (${outbox.reason})`}`,
    };
  }
  if (reached?.via === 'transcript')
    return { kind: 'read', name: 'Read', detail: 'the ferret’s transcript shows it as a message from you' };
  if (reached?.answered === true)
    return { kind: 'answered', name: 'Answered', detail: 'kept on this item; the ferret has replied since' };
  return { kind: 'queued', name: 'On the machine', detail: 'kept on this item; the ferret has not replied to it yet' };
};

function ReceiptMark({ kind }: { readonly kind: HistoryReceipt['kind'] }) {
  if (kind === 'sending' || kind === 'held')
    return <Clock aria-hidden="true" className="fy-receipt-mark" data-receipt-mark={kind} size={12} />;
  if (kind === 'typed')
    return <Pencil aria-hidden="true" className="fy-receipt-mark" data-receipt-mark={kind} size={12} />;
  if (kind === 'cancelled')
    return <Ban aria-hidden="true" className="fy-receipt-mark" data-receipt-mark={kind} size={12} />;
  if (kind === 'unconfirmed')
    return <CircleHelp aria-hidden="true" className="fy-receipt-mark" data-receipt-mark={kind} size={12} />;
  if (kind === 'saved')
    return <Check aria-hidden="true" className="fy-receipt-mark" data-receipt-mark="saved" size={12} />;
  if (kind === 'queued') return <Check aria-hidden="true" className="fy-receipt-mark" size={12} />;
  return <CheckCheck aria-hidden="true" className="fy-receipt-mark" data-receipt-mark={kind} size={12} />;
}

/** The foot of a row: its time, and — on the owner's words — the receipt mark that opens what it means. */
function MessageFoot({
  at,
  receipt,
  record,
  side,
}: {
  readonly at: number;
  readonly receipt?: HistoryReceipt;
  readonly record?: LedgerSendRecord | undefined;
  readonly side: 'own' | 'other';
}) {
  const [open, setOpen] = useState(false);
  const clock = at === 0 ? undefined : clockOfInstant(at);
  if (receipt === undefined) {
    if (clock === undefined) return null;
    return (
      <div className="fy-receipt-line" data-message-footer="" data-side={side}>
        <time dateTime={new Date(at).toISOString()} title={clock.full}>
          {clock.short}
        </time>
      </div>
    );
  }
  const sent =
    clock === undefined
      ? undefined
      : `${receipt.kind === 'saved' || receipt.kind === 'failed' ? 'written' : 'sent'} ${clock.full}`;
  return (
    <>
      <div className="fy-receipt-line" data-message-footer="" data-side={side}>
        <button
          aria-expanded={open}
          aria-label={sent === undefined ? receipt.name : `${receipt.name}, ${sent}`}
          className="fy-receipt"
          data-send-fate={record?.fate}
          data-send-receipt={receipt.kind}
          onClick={() => setOpen(current => !current)}
          title={[receipt.name, receipt.detail, sent].filter(line => line !== undefined).join('\n')}
          type="button"
        >
          {clock === undefined ? null : <time aria-hidden="true">{clock.short}</time>}
          <ReceiptMark kind={receipt.kind} />
        </button>
      </div>
      {open ? (
        <p className="fy-receipt-detail" data-send-reason="" data-side={side}>
          {sent === undefined ? receipt.detail : `${receipt.name} · ${sent} — ${receipt.detail}`}
        </p>
      ) : (
        <span className="sr-only">{receipt.detail}</span>
      )}
    </>
  );
}

/** The owner's words: the chat's bubble, its time and its receipt at the foot. */
export function OwnWordsRow({
  at,
  reached,
  children,
}: {
  readonly at: number;
  readonly reached: OwnerWordsReach | undefined;
  readonly children: ReactNode;
}) {
  return (
    <article className="fy-message fy-message-user" data-transcript-kind="user">
      <span className="sr-only">You said:</span>
      {children}
      <MessageFoot at={at} receipt={historyReceipt(reached)} record={reached?.send} side="own" />
    </article>
  );
}

/** The ferret's (or Ferretry's) words: the chat's agent text, the name small above and the time at the foot. */
export function AgentWordsRow({
  at,
  label,
  aside,
  children,
}: {
  readonly at: number;
  readonly label: string;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <article className="fy-message fy-message-assistant" data-transcript-kind="assistant">
      <header className="fy-message__label">{label}</header>
      {aside}
      {children}
      <MessageFoot at={at} side="other" />
    </article>
  );
}
