/**
 * THE OWNER'S REPLY ON AN AGENDA ITEM, DRAWN AS WHAT IT IS.
 *
 * What the owner says about an item (a pick, typed words, a "done", a reply that names `^A6`) reaches the ferret as an ordinary chat message,
 * and a bubble of that raw text buries the answer under a reference and a quoted ask. So a message the one reader (`readOwnerReply`)
 * recognises is drawn as a compact card per reply instead of the words:
 *
 *   * a header row: what happened (`Answered`, `Reply`, `Done`, …) and the item's reference chip, which is the reference grammar's own
 *     `^A6`, proved and opened exactly as everywhere else;
 *   * the item's title, muted and clamped: the one the text itself carried, else the one the held list knows, else none;
 *   * the owner's words, prominent, and an option they picked as a selected pill.
 *
 * NOTHING IS HIDDEN. The text the ferret received is one tap away ("Show sent text"); the card is a reading of it, never a replacement.
 * The card is only a body: the time, the ticks and the menu of the owner's message stay the chat's own, so the message is one element
 * from sent to landed.
 */

import { type OwnerReply, type OwnerReplyKind, type OwnerReplyPart } from '@ferretry/core-asks/contract/v2';
import { Check } from 'lucide-react';
import { useId, useState } from 'react';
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
  return (
    <section className="fy-agenda-msg-part" data-agenda-kind={part.kind}>
      <header className="fy-agenda-msg-head">
        <span className="fy-agenda-msg-kind">{replyLabel(part)}</span>
        {part.task === undefined ? null : <ReferenceChip id={part.task} reference="&" />}
        {part.items.map(item => (
          <ReferenceChip id={item.id} key={item.id} />
        ))}
      </header>
      {part.task === undefined ? null : <p className="fy-agenda-msg-title">The result of &{part.task}</p>}
      {part.items.map(item => {
        const title = item.title ?? titleOf(item.id);
        return title === undefined || title === '' ? null : (
          <p className="fy-agenda-msg-title" key={item.id}>
            {title}
          </p>
        );
      })}
      {part.choice === undefined ? null : (
        <p className="fy-agenda-msg-choice">
          <span className="fy-agenda-msg-option">
            <Check aria-hidden="true" size={14} strokeWidth={2.5} />
            <span>{part.choice}</span>
          </span>
        </p>
      )}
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

/** The owner's message as reply cards: one per reply, with what the ferret was sent one tap away. */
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
  return (
    <div className="fy-agenda-msg" data-agenda-message={reply.parts.length > 1 ? 'batch' : 'single'}>
      {reply.parts.map((part, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts are a fixed reading of one text, in its order
        <ReplyPart key={at} part={part} titleOf={titleOf} />
      ))}
      <div className="fy-agenda-msg-raw-bar">
        <button
          aria-controls={rawId}
          aria-expanded={raw}
          className="fy-agenda-msg-raw-toggle"
          onClick={() => setRaw(open => !open)}
          type="button"
        >
          {raw ? 'Hide sent text' : 'Show sent text'}
        </button>
        <CopyButton label="Copy the sent text" text={text} write={write} />
      </div>
      {raw ? (
        <pre className="fy-agenda-msg-raw" id={rawId}>
          {text}
        </pre>
      ) : null}
    </div>
  );
}
