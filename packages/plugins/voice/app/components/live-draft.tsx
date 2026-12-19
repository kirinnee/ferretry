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
 * A turn the SPEAKER LOCK did not send (another voice, or too short to tell) stays as a GREYED, struck-through bubble with the
 * reason under it ("Not sent — another voice"): the person sees what was ignored. It is never a message. Under it ONE button,
 * "That was me", sends those words at once as the person's own message (the machine does it, and learns the voice); it hides on the
 * tap, and when the machine no longer holds the turn a short note says so.
 */
import './voice-mode.css';
import { useState } from 'react';
import type { ConversationRowEntry } from '@ferretry/plugin-conversation/contract';
import {
  CLAIM_EXPIRED_SENTENCE,
  CLAIM_FAILED_SENTENCE,
  CLAIM_LABEL,
  sendClaim,
} from '../features/speaker-lock/claim.ts';
import { HELD_LABEL, notSentLabel } from '../features/speaker-lock/speaker-view.ts';
import type { LiveDraft } from '../lib/voice-mode/draft.ts';
import { Button } from '../shell-voice.ts';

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
    // A not-sent turn with no words yet has nothing to grey: its label waits for them.
    if (draft.notSent !== undefined && draft.text === '') return false;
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
  /** The ferret whose stream is open: "That was me" asks that stream (`claim.ts`) to claim a turn. Without it the button is not drawn. */
  readonly ferretId?: string;
}

/** A turn the speaker lock did not send: greyed, with the reason and, until it is tapped or too late, the one button. */
function NotSentBubble({
  draft,
  onClaim,
}: {
  readonly draft: LiveDraft;
  readonly onClaim: ((turn: number) => void) | undefined;
}) {
  const [tapped, setTapped] = useState(false);
  const claimable = onClaim !== undefined && draft.notSent !== undefined && draft.unclaimed === undefined && !tapped;
  return (
    <div
      aria-live="off"
      className="fy-voice-draft fy-voice-draft--not-sent"
      data-live-draft={draft.turn}
      data-live-draft-not-sent={draft.notSent}
    >
      <span className="fy-voice-draft__words">{draft.text}</span>
      <span className="fy-voice-draft__why">{draft.notSent === undefined ? '' : notSentLabel(draft.notSent)}</span>
      {draft.unclaimed === undefined ? null : (
        <span className="fy-voice-draft__late" data-live-draft-unclaimed={draft.unclaimed} role="status">
          {draft.unclaimed === 'expired' ? CLAIM_EXPIRED_SENTENCE : CLAIM_FAILED_SENTENCE}
        </span>
      )}
      {claimable ? (
        <Button
          className="fy-voice-draft__claim"
          data-live-draft-claim={draft.turn}
          onClick={() => {
            setTapped(true);
            onClaim(draft.turn);
          }}
          type="button"
        >
          {CLAIM_LABEL}
        </Button>
      ) : null}
    </div>
  );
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

export function LiveDraftBubbles({ drafts, rows, sends = [], ferretId }: LiveDraftProps) {
  const shown = pendingDrafts(drafts, rows, sends);
  if (shown.length === 0) return null;
  return (
    <>
      {shown.map(draft =>
        draft.held === true ? (
          <HeldBubble draft={draft} key={draft.turn} />
        ) : draft.notSent !== undefined ? (
          <NotSentBubble
            draft={draft}
            key={draft.turn}
            onClaim={ferretId === undefined ? undefined : turn => sendClaim(ferretId, turn)}
          />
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
