/**
 * THE LIVE DRAFT BUBBLE (voice round 11, S1): the person's own words as the machine hears them, in a grey bubble where their
 * message will land (the bottom of the chat, just above the composer, so the composer's own draft is untouched).
 *
 * "…" while the machine hears speech and has no words yet; each new revision replaces the text (never appended); the final text
 * stays until the chat has the real message, the row whose send id is `<streamId>:<turn>`, and then the bubble is gone: to the
 * person it was one message that corrected itself. It is never sent, never stored and never read aloud. Reduced motion: no fade.
 *
 * A turn the SPEAKER LOCK did not send (another voice, or too short to tell) stays as a GREYED, struck-through bubble with the
 * reason under it ("Not sent — another voice"): the person sees what was ignored. It is never a message.
 */
import './voice-mode.css';
import type { ConversationRowEntry } from '@ferretry/plugin-conversation/contract';
import { notSentLabel } from '../features/speaker-lock/speaker-view.ts';
import type { LiveDraft } from '../lib/voice-mode/draft.ts';

/** The drafts still to draw: those whose message has not landed in the chat yet. */
const pendingDrafts = (
  drafts: readonly LiveDraft[],
  rows: readonly Pick<ConversationRowEntry, 'send'>[],
): readonly LiveDraft[] =>
  drafts.filter(
    draft =>
      // A not-sent turn with no words yet has nothing to grey: its label waits for them.
      (draft.notSent === undefined || draft.text !== '') &&
      (draft.sendId === undefined || !rows.some(row => row.send?.sendId === draft.sendId)),
  );

export interface LiveDraftProps {
  readonly drafts: readonly LiveDraft[];
  readonly rows: readonly Pick<ConversationRowEntry, 'send'>[];
}

export function LiveDraftBubbles({ drafts, rows }: LiveDraftProps) {
  const shown = pendingDrafts(drafts, rows);
  if (shown.length === 0) return null;
  return (
    <>
      {shown.map(draft =>
        draft.notSent !== undefined ? (
          <p
            aria-live="off"
            className="fy-voice-draft fy-voice-draft--not-sent"
            data-live-draft={draft.turn}
            data-live-draft-not-sent={draft.notSent}
            key={draft.turn}
          >
            <span className="fy-voice-draft__words">{draft.text}</span>
            <span className="fy-voice-draft__why">{notSentLabel(draft.notSent)}</span>
          </p>
        ) : (
          <p
            aria-live="off"
            className="fy-voice-draft"
            data-live-draft={draft.turn}
            data-live-draft-final={draft.final ? 'true' : 'false'}
            key={draft.turn}
          >
            {draft.text === '' ? '…' : draft.text}
          </p>
        ),
      )}
    </>
  );
}
