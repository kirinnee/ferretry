/**
 * A message this ferret SENT another, shown as what it is instead of the shell command that sent it.
 *
 * The ferret runs the CLI's `send` in its shell, so the transcript holds a tool call reading
 * `Bash · fy send tanna "…"` — a command the reader has to parse to learn that a message went out, to
 * whom, and whether it arrived. This card says those three things: "Sent to" and the recipient as a
 * proved `:name` reference, the message, and where it got to, drawn with the same receipt marks the
 * reader's own messages wear. A failure names its reason in the CLI's own words.
 *
 * The call it came from is still there, under "Show command" in the opened state, because a card that hid the
 * command entirely would leave the reader nothing to check it against (`peer-delivery.ts` reads it).
 */

import { useEffect, useId, useState } from 'react';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { clockOfInstant } from '@ferretry/app';
import type { SentMessage, SentState } from './peer-delivery.ts';
import type { SendReceiptKind } from './send-receipt-model.ts';
import type { TranscriptEntry } from './transcript-entries.ts';
import { PeerName } from '../transcript/agent-message-rows.tsx';
import { LetterWords } from '../hypermedia/letter-words.tsx';
import { ReceiptMark } from '@ferretry/app';
import { useReferenceSurface } from '@ferretry/app';
import { MessageFooter } from './send-receipt.tsx';
import { ToolGroup } from './tool-group.tsx';

/**
 * How each state reads: one short word on the card's one-line foot (&F949), the whole meaning on hover and to a screen
 * reader, and the receipt mark it wears.
 */
const STATES: Readonly<
  Record<SentState, { readonly word: string; readonly detail?: string; readonly mark: SendReceiptKind }>
> = {
  sending: { word: 'Sending…', mark: 'sending' },
  queued: { word: 'Queued', detail: 'it reads this when its current turn ends', mark: 'queued' },
  held: { word: 'Held', mark: 'queued' },
  delivered: { word: 'Delivered', mark: 'delivered' },
  replied: { word: 'Replied', mark: 'answered' },
  failed: { word: 'Not delivered', mark: 'failed' },
};

/** A held send whose time has come. */
const HOLD_OVER: (typeof STATES)[SentState] = { word: 'Sent', mark: 'queued' };

/**
 * Why a held send waits: an FYI for the receiver's turn to end, an action for the batch's time (&B157). The foot's
 * visible word stays "Held" so the line stays one line on a phone (&F949); this is the tooltip and the screen reader's.
 */
const heldDetail = (sent: SentMessage, due: string | undefined): string | undefined => {
  if (sent.hold?.kind === 'fyi') return `delivered when ${displayCallsign(sent.to)}'s turn ends`;
  if (sent.hold?.kind === 'batch') return `delivered at ${due ?? sent.hold.until}, batched with its other messages`;
  return undefined;
};

/** Whether `instant` has passed, on this device's clock: the row changes by itself when it does. */
const usePassed = (instant: number | undefined): boolean => {
  const [now, setNow] = useState(Date.now);
  const passed = instant !== undefined && instant <= now;
  // Counted from NOW, not from the mount: a card drawn while its command still ran learns the instant later.
  useEffect(() => {
    if (instant === undefined || passed) return undefined;
    const timer = setTimeout(() => setNow(Math.max(instant, Date.now())), Math.max(0, instant - Date.now()));
    return () => clearTimeout(timer);
  }, [instant, passed]);
  return passed;
};

/** What a send's body says when this reader could not see the words. */
const unseenBody = (sent: SentMessage): string =>
  sent.messageFile === undefined
    ? 'The message was composed by a shell command.'
    : `The message was read from ${sent.messageFile}.`;

export function SentMessageRow({
  entry,
  sent,
  rhythm,
  live = false,
  isLast = false,
}: {
  readonly entry: TranscriptEntry;
  readonly sent: SentMessage;
  readonly rhythm: Record<string, string | undefined>;
  readonly live?: boolean;
  readonly isLast?: boolean;
}) {
  const surface = useReferenceSurface();
  const [showCommand, setShowCommand] = useState(false);
  // A held send says when it goes, in the CLI's terms: true when it was sent, and all the sender knows (&B157 — GAP:
  // the card does not follow it to Delivered; that is the receiver's send ledger, read from the sender's chat). Past
  // that time it is held no more, and nothing here says it was read: it reads "Sent".
  const over = usePassed(sent.state === 'held' ? sent.dueAt : undefined);
  const due = clockOfInstant(sent.dueAt)?.short;
  const known = over ? HOLD_OVER : STATES[sent.state];
  const heldWhy = sent.state !== 'held' ? undefined : over ? `it was due at ${due}` : heldDetail(sent, due);
  const state = heldWhy === undefined ? known : { ...known, detail: heldWhy };
  const reason = sent.state === 'failed' && sent.reason !== undefined && sent.reason !== '' ? sent.reason : undefined;
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <article
      className="fy-message fy-message-sent"
      data-sent-state={sent.state}
      data-transcript-kind="sent"
      {...rhythm}
    >
      {/* THE HEAD LINE (D13 3), the shape of a received message: "to" and the name (it opens that ferret's chat), where it got to,
          one quiet word when it waits for a reply, the time and ticks at the end. A failure's reason, in the CLI's own words,
          is the one thing that takes a line of its own, and it stays in the open. */}
      <header className="fy-sent-head">
        <span className="fy-sent-to">to</span>
        <PeerName peer={{ name: sent.to }} surface={surface} />
        <span
          className="fy-sent-state"
          data-sent-state={sent.state}
          role={sent.state === 'failed' ? 'alert' : undefined}
          title={state.detail === undefined ? state.word : `${state.word} — ${state.detail}`}
        >
          <ReceiptMark className="fy-sent-mark" kind={state.mark} />
          <span className="fy-sent-word">
            {state.word}
            {state.detail === undefined ? null : <span className="sr-only"> — {state.detail}</span>}
            {/* The alert says why, too: the visible reason below is drawn for the eye only. */}
            {reason === undefined ? null : <span className="sr-only">: {reason}</span>}
          </span>
        </span>
        {sent.ask ? <span className="fy-peer-kind">waits for a reply</span> : null}
        <MessageFooter clock={clockOfInstant(entry.at)} side="other" />
      </header>
      {reason === undefined ? null : (
        <p aria-hidden="true" className="fy-sent-reason" data-sent-reason="">
          {reason}
        </p>
      )}
      {/* TWO LINES at rest, cut by the stylesheet alone; a press on the words opens the rest (not on a link, not over a selection). */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the keyboard and a screen reader have the toggle button */}
      <div
        className="fy-sent-text"
        data-open={open ? '' : undefined}
        id={bodyId}
        onClick={event => {
          if ((event.target as HTMLElement).closest('a, button') !== null) return;
          if ((globalThis.getSelection?.()?.toString() ?? '') !== '') return;
          setOpen(current => !current);
        }}
      >
        {sent.body === null ? (
          <p className="fy-sent-unseen">{unseenBody(sent)}</p>
        ) : (
          <LetterWords className="fy-sent-body" text={sent.body} />
        )}
      </div>
      <button
        aria-controls={bodyId}
        aria-expanded={open}
        className="fy-peer-more"
        onClick={() => setOpen(current => !current)}
        type="button"
      >
        {open ? 'Show less' : 'Show more'}
      </button>
      {/* "Show command" lives only in the opened state: the call it came from, for checking, one press further. */}
      {open ? (
        <div className="fy-sent-foot">
          <span className="fy-sent-command">
            <button
              aria-expanded={showCommand}
              className="fy-sent-command-toggle"
              onClick={() => setShowCommand(current => !current)}
              type="button"
            >
              {showCommand ? 'Hide command' : 'Show command'}
            </button>
          </span>
        </div>
      ) : null}
      {open && showCommand && entry.tools !== undefined ? (
        <ToolGroup calls={entry.tools} isLast={isLast} live={live} />
      ) : null}
    </article>
  );
}
