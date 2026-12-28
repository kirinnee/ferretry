/**
 * THE OWNER'S REPLY ON AN AGENDA ITEM, DRAWN AS WHAT IT IS.
 *
 * What the owner says about an item (a pick, typed words, a "done", a reply that names `^A6`) reaches the ferret as an ordinary chat message,
 * and a bubble of that raw text buries the answer under a reference and a quoted ask. So a message the one reader (`readOwnerReply`)
 * recognises is drawn as a compact card per reply instead of the words:
 *
 *   * ONE ROW (D13 1): what happened (`Done`, or the picked choice's own label), the item's title, its reference chip, which is the reference
 *     grammar's own `^A6`, proved and opened exactly as everywhere else; the chat's time and ticks end the same row;
 *   * the owner's words, whole, under that row.
 *
 * NOTHING IS HIDDEN. The text the ferret received is one press away: a press on the card opens it with its copy key, and the same
 * control stays in the page for the keyboard and a screen reader ("Show sent text"); the card is a reading of it, never a replacement.
 * The card is only a body: the time, the ticks and the menu of the owner's message stay the chat's own, so the message is one element
 * from sent to landed.
 */

import type { OwnerReply, OwnerReplyKind, OwnerReplyPart } from '@ferretry/core-asks/contract/v2';
import { Check } from 'lucide-react';
import { type MouseEvent, useId, useState } from 'react';
import { browserClipboardWriter, type ClipboardWriter, CopyButton, Markdown, useReferenceSurface } from '../shell.ts';

/** The title of an item the text did not name, when the app holds it; `undefined` when it does not. */
export type ReplyTitleLookup = (id: string) => string | undefined;

/** What each kind says happened, as the card's header names it. */
const KIND_LABEL: Readonly<Record<OwnerReplyKind, string>> = {
  answer: 'Answered',
  done: 'Done',
  dismissed: 'Dismissed',
  'needs-info': 'Needs more info',
  discuss: 'Discussing',
  re: 'Reply',
};

/** What an act that is not a plain pick says, in place of `Answered`. */
const ACT_LABEL: Readonly<Record<string, string>> = {
  approve: 'Approved',
  reject: 'Rejected',
  good: 'Good',
  clarify: 'Answered',
  'ask-again': 'Asked again',
  'sent, not everything is done': 'Sent, not everything is done',
};

/** The header's words for one reply. */
const replyLabel = (part: Pick<OwnerReplyPart, 'kind' | 'act'>): string =>
  (part.act === undefined ? undefined : ACT_LABEL[part.act]) ?? KIND_LABEL[part.kind];

/** The `^A6` chip: the reference grammar's own token, so it is proved and opened like every other reference. */
function ReferenceChip({ id, reference = '^' }: { readonly id: string; readonly reference?: '^' | '&' }) {
  const surface = useReferenceSurface();
  return (
    <div className="fy-agenda-msg-chip" data-agenda-item={id}>
      <Markdown text={`${reference}${id}`} {...surface} />
    </div>
  );
}

function ReplyPart({ part, titleOf }: { readonly part: OwnerReplyPart; readonly titleOf: ReplyTitleLookup }) {
  const titles = part.items
    .map(item => item.title ?? titleOf(item.id))
    .filter((title): title is string => title !== undefined && title !== '');
  return (
    <section className="fy-agenda-msg-part" data-agenda-kind={part.kind}>
      {/* THE ONE ROW: what, the title, the number. The chat's time and ticks end it (chat.css). */}
      <div className="fy-agenda-msg-row">
        {part.choice === undefined ? (
          <span className="fy-agenda-msg-kind">{replyLabel(part)}</span>
        ) : (
          <>
            {/* The choice's own label is the "what"; the kind stays for a screen reader. */}
            <span className="fy-agenda-msg-kind sr-only">{replyLabel(part)}</span>
            <span className="fy-agenda-msg-option">
              <Check aria-hidden="true" size={14} strokeWidth={2.5} />
              <span>{part.choice}</span>
            </span>
          </>
        )}
        {part.task === undefined ? null : <span className="fy-agenda-msg-title">The result of &{part.task}</span>}
        {titles.length === 0 ? null : <span className="fy-agenda-msg-title">{titles.join(' · ')}</span>}
        {part.task === undefined ? null : <ReferenceChip id={part.task} reference="&" />}
        {part.items.map(item => (
          <ReferenceChip id={item.id} key={item.id} />
        ))}
      </div>
      {part.unlabelled === undefined ? null : <p className="fy-agenda-msg-note">Picked {part.unlabelled}</p>}
      {part.words === '' ? null : <p className="fy-agenda-msg-text">{part.words}</p>}
      {part.note === undefined ? null : (
        <p className="fy-agenda-msg-note">
          <span className="fy-agenda-msg-note-label">Note:</span> {part.note}
        </p>
      )}
    </section>
  );
}

/** The owner's message as reply cards: one per reply, with what the ferret was sent one press away. */
export function OwnerReplyCards({
  reply,
  text,
  titleOf,
  write = browserClipboardWriter(),
}: {
  readonly reply: OwnerReply;
  readonly text: string;
  readonly titleOf: ReplyTitleLookup;
  /** The clipboard the copy control writes through; the browser's by default. */
  readonly write?: ClipboardWriter;
}) {
  const [raw, setRaw] = useState(false);
  const rawId = useId();
  // A press on the card opens what was sent, unless it lands on a link or a control, or ends a text selection.
  const press = (event: MouseEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement).closest('a, button')) return;
    if ((globalThis.getSelection?.()?.toString() ?? '') !== '') return;
    setRaw(open => !open);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the keyboard and a screen reader have the toggle button inside
    <div className="fy-agenda-msg" data-agenda-message={reply.parts.length > 1 ? 'batch' : 'single'} onClick={press}>
      {reply.parts.map((part, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts are a fixed reading of one text, in its order
        <ReplyPart key={at} part={part} titleOf={titleOf} />
      ))}
      {/* Out of sight at rest, in the page for the keyboard and a screen reader; shown while it has focus. */}
      <button
        aria-controls={rawId}
        aria-expanded={raw}
        className="fy-agenda-msg-raw-toggle"
        onClick={event => {
          event.stopPropagation();
          setRaw(open => !open);
        }}
        type="button"
      >
        {raw ? 'Hide sent text' : 'Show sent text'}
      </button>
      {raw ? (
        <div className="fy-agenda-msg-raw-open">
          <pre className="fy-agenda-msg-raw" id={rawId}>
            {text}
          </pre>
          <CopyButton label="Copy the sent text" text={text} write={write} />
        </div>
      ) : null}
    </div>
  );
}
