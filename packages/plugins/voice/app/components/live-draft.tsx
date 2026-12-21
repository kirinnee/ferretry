/**
 * THE LIVE DRAFT BUBBLE (voice round 11, S1): the person's own words as the machine hears them, in a grey bubble where their
 * message will land (the bottom of the chat, just above the composer, so the composer's own draft is untouched).
 *
 * "…" while the machine hears speech and has no words yet; each new revision replaces the text (never appended); the final text
 * stays until the chat has the real message, the row whose send id is `<streamId>:<turn>`, and then the bubble is gone: to the
 * person it was one message that corrected itself. It is never sent, never stored and never read aloud. Reduced motion: no fade.
 *
 * Words the machine HOLDS (an unfinished sentence, or a turn too short to tell) are ONE bubble marked "Not sent yet" that grows as
 * more words join it (the draft reducer, `draft.ts`); when it sends, the chat's own message replaces it, and when it runs out it is
 * the greyed one below. Never a stack of fragments.
 *
 * A turn the SPEAKER LOCK did not send (another voice, or too short to tell) is not a bubble: it is the small chip on the
 * composer's edge (`features/speaker-lock/rejected-chips.tsx`), which takes no height in the page.
 */
import './voice-mode.css';
import type { ConversationRowEntry } from '@ferretry/plugin-conversation/contract';
import { HELD_LABEL } from '../features/speaker-lock/speaker-view.ts';
import type { LiveDraft } from '../lib/voice-mode/draft.ts';

/** What the bubble needs of a chat row: whether it is the send, and (to know a reply began) its id and kind. */
type DraftRow = Pick<ConversationRowEntry, 'send'> & Partial<Pick<ConversationRowEntry, 'id' | 'kind'>>;

/**
 * The drafts still to draw: those whose message has not landed in the chat yet.
 *
 * THE SPOKEN TURN IS ALWAYS BEFORE ITS REPLY. This bubble sits under the whole chat, so a SENT turn leaves it the moment the
 * chat can draw that turn in its own place (the chat's rows carry it, or the daemon's ledger has the send: `sends`).
 * A reply re-keying from draft to transcript is not proof this send arrived: keep its only copy until the handoff.
 */
const pendingDrafts = (
  drafts: readonly LiveDraft[],
  rows: readonly DraftRow[],
  sends: readonly { readonly sendId: string }[],
): readonly LiveDraft[] =>
  drafts.filter(draft => {
    // A turn that was not sent is the composer's chip, not a bubble.
    if (draft.notSent !== undefined) return false;
    if (draft.sendId === undefined) return true;
    const { sendId } = draft;
    if (rows.some(row => row.send?.sendId === sendId) || sends.some(send => send.sendId === sendId)) return false;
    return true;
  });

export interface LiveDraftProps {
  readonly drafts: readonly LiveDraft[];
  readonly rows: readonly DraftRow[];
  /** The daemon's send ledger (`ConversationAboveComposerProps.sends`): a turn it holds is drawn by the chat, in place. */
  readonly sends?: readonly { readonly sendId: string }[];
}

/** Words the machine holds: one message that has not been sent, with the words so far and a small badge saying so. */
function HeldBubble({ draft }: { readonly draft: LiveDraft }) {
  return (
    <div
      aria-live="off"
      className="fy-voice-draft fy-voice-draft--held"
      data-live-draft={draft.turn}
      data-live-draft-held="true"
    >
      <span className="fy-voice-draft__held-words">{draft.text}</span>
      <span className="kt-badge fy-voice-draft__held-badge">
        <span className="kt-badge__text">{HELD_LABEL}</span>
      </span>
    </div>
  );
}

export function LiveDraftBubbles({ drafts, rows, sends = [] }: LiveDraftProps) {
  const shown = pendingDrafts(drafts, rows, sends);
  if (shown.length === 0) return null;
  return (
    <>
      {shown.map(draft =>
        draft.held === true ? (
          <HeldBubble draft={draft} key={draft.turn} />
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
