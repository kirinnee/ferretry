/**
 * THE LIVE DRAFT BUBBLE (voice round 11, S1): the person's own words as the machine hears them, in a grey bubble where their
 * message will land (the bottom of the chat, just above the composer, so the composer's own draft is untouched).
 *
 * "…" while the machine hears speech and has no words yet; each new revision replaces the text (never appended); the final text
 * stays until the chat has the real message, the row whose send id is `<streamId>:<turn>`, and then the bubble is gone: to the
 * person it was one message that corrected itself. It is never sent, never stored and never read aloud. Reduced motion: no fade.
 */
import './voice-mode.css';
import type { ConversationRowEntry } from '@ferretry/plugin-conversation/contract';
import type { LiveDraft } from '../lib/voice-mode/draft.ts';

/** The drafts still to draw: those whose message has not landed in the chat yet. */
const pendingDrafts = (
  drafts: readonly LiveDraft[],
  rows: readonly Pick<ConversationRowEntry, 'send'>[],
): readonly LiveDraft[] =>
  drafts.filter(draft => draft.sendId === undefined || !rows.some(row => row.send?.sendId === draft.sendId));

export interface LiveDraftProps {
  readonly drafts: readonly LiveDraft[];
  readonly rows: readonly Pick<ConversationRowEntry, 'send'>[];
}

export function LiveDraftBubbles({ drafts, rows }: LiveDraftProps) {
  const shown = pendingDrafts(drafts, rows);
  if (shown.length === 0) return null;
  return (
    <>
      {shown.map(draft => (
        <p
          aria-live="off"
          className="fy-voice-draft"
          data-live-draft={draft.turn}
          data-live-draft-final={draft.final ? 'true' : 'false'}
          key={draft.turn}
        >
          {draft.text === '' ? '…' : draft.text}
        </p>
      ))}
    </>
  );
}
