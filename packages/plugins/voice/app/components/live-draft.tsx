/**
 * THE LIVE DRAFT BUBBLE (voice round 11, S1): the person's own words as the machine hears them, in a grey bubble where their
 * message will land (the bottom of the chat, just above the composer, so the composer's own draft is untouched).
 *
 * "…" while the machine hears speech and has no words yet; each new revision replaces the text (never appended); the final text
 * stays until the chat has the real message, the row whose send id is `<streamId>-<turn>`, and then the bubble is gone: to the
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
import { readVoiceMessage } from '@ferretry/plugin-conversation/contract';
import { useEffect, useState } from 'react';
import { HELD_LABEL } from '../features/speaker-lock/speaker-view.ts';
import type { LiveDraft } from '../lib/voice-mode/draft.ts';

/** What the bubble needs of a chat row: whether it is the send, its words and time (to know it landed), and its id and kind. */
type DraftRow = Pick<ConversationRowEntry, 'send'> &
  Partial<Pick<ConversationRowEntry, 'id' | 'kind' | 'text' | 'at' | 'peer'>>;

/** Said under a sent line whose message has not shown up in the chat. */
export const NOT_IN_CHAT_LABEL = 'Not in the chat yet';

/** How long a sent line may wait for its message before it says so. */
const NOT_IN_CHAT_AFTER_MS = 60_000;

/** The clock of the machine and of this device can differ: a message this much before the line began still counts as after it. */
const CLOCK_SLACK_MS = 30_000;

const squash = (value: string): string => value.normalize('NFC').replace(/\s+/gu, ' ').trim();

/** The person's own words of a chat row: what they said, without the voice notes in front. */
const wordsOf = (text: string): string => squash(readVoiceMessage(text)?.words ?? text);

/** Whether a send id is this turn's: `<streamId>-<turn>`, or `<streamId>:<turn>` of a machine not updated yet. */
const isOfTurn = (sendId: string, turn: number): boolean => sendId.endsWith(`-${turn}`) || sendId.endsWith(`:${turn}`);

/**
 * The lines whose message is in the chat, by turn.
 *
 * A line is its message's when (1) the chat row IS that send (its send id is the line's) or the daemon's ledger holds that send,
 * or (2) a message of the person's own, with the line's words, was written no earlier than the line began (even one the chat tied to a
 * send whose `sent` word this screen never saw). The second is what keeps
 * a line from staying for good when the first cannot be proved: a `sent` word that never reached this screen (two sentences fast, a
 * moved or reloaded page), a harness whose row the chat cannot tie to the send, or a send the ledger does not list.
 * One message takes ONE line (the same sentence said twice is two lines and two messages), taken in the order the lines began.
 */
const landedTurns = (
  drafts: readonly LiveDraft[],
  rows: readonly DraftRow[],
  sends: readonly { readonly sendId: string }[],
): ReadonlySet<number> => {
  const landed = new Set<number>();
  const taken = new Set<number>();
  /** The lines already tied to their own row by send id: that row is theirs, and they take no second one by words. */
  const tied = new Set<number>();
  const ordered = drafts.filter(draft => draft.notSent === undefined).toSorted((a, b) => a.turn - b.turn);
  for (const draft of ordered) {
    const { sendId } = draft;
    if (sendId === undefined) continue;
    const at = rows.findIndex(row => row.send?.sendId === sendId);
    if (at !== -1) {
      landed.add(draft.turn);
      tied.add(draft.turn);
      taken.add(at);
    } else if (sends.some(send => send.sendId === sendId)) landed.add(draft.turn);
  }
  for (const draft of ordered) {
    // Words still being heard, or held for more, are not a sent message: only a line the machine has made final (or sent) can land by its words.
    if (tied.has(draft.turn) || draft.held === true || (!draft.final && draft.sendId === undefined)) continue;
    if (draft.text === '' || draft.seenAt === undefined) continue;
    const words = squash(draft.text);
    const from = draft.seenAt - CLOCK_SLACK_MS;
    const at = rows.findIndex(
      (row, index) =>
        !taken.has(index) &&
        row.kind === 'user' &&
        row.peer === undefined &&
        // A row tied to a send counts only for a line that never learned its own send id, and only when that send is this turn's (`isOfTurn`):
        // a line that knows its id is proved by the id, so an older stream's row with the same words (turns count from 0 again) is never taken for it.
        (row.send === undefined || (draft.sendId === undefined && isOfTurn(row.send.sendId, draft.turn))) &&
        row.at !== undefined &&
        row.at >= from &&
        row.text !== undefined &&
        wordsOf(row.text) === words,
    );
    if (at === -1) continue;
    taken.add(at);
    landed.add(draft.turn);
  }
  return landed;
};

/**
 * The drafts still to draw: those whose message has not landed in the chat yet (`landedTurns`).
 *
 * THE SPOKEN TURN IS ALWAYS BEFORE ITS REPLY. This bubble sits under the whole chat, so a SENT turn leaves it the moment the
 * chat can draw that turn in its own place (the chat's rows carry it, or the daemon's ledger has the send: `sends`).
 * A reply re-keying from draft to transcript is not proof this send arrived: keep its only copy until the handoff.
 */
const pendingDrafts = (
  drafts: readonly LiveDraft[],
  rows: readonly DraftRow[],
  sends: readonly { readonly sendId: string }[],
): readonly LiveDraft[] => {
  const landed = landedTurns(drafts, rows, sends);
  // A turn that was not sent is the composer's chip, not a bubble.
  return drafts.filter(draft => draft.notSent === undefined && !landed.has(draft.turn));
};

export interface LiveDraftProps {
  readonly drafts: readonly LiveDraft[];
  readonly rows: readonly DraftRow[];
  /** The daemon's send ledger (`ConversationAboveComposerProps.sends`): a turn it holds is drawn by the chat, in place. */
  readonly sends?: readonly { readonly sendId: string }[];
  /** The clock (epoch ms); the device's own unless a test hands one. */
  readonly now?: () => number;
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

/** A sent line that has waited longer than it should for its message: it stays, and says so. */
const waitedTooLong = (draft: LiveDraft, nowMs: number): boolean =>
  draft.final && draft.seenAt !== undefined && nowMs - draft.seenAt > NOT_IN_CHAT_AFTER_MS;

export function LiveDraftBubbles({ drafts, rows, sends = [], now = Date.now }: LiveDraftProps) {
  const shown = pendingDrafts(drafts, rows, sends);
  const waiting = shown.some(draft => draft.final && draft.held !== true);
  const [, tick] = useState(0);
  // A line waiting for its message looks at the clock again now and then, to say so when it has waited too long.
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => tick(count => count + 1), 5_000);
    return () => clearInterval(timer);
  }, [waiting]);
  if (shown.length === 0) return null;
  const nowMs = now();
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
            {waitedTooLong(draft, nowMs) ? (
              <span className="fy-voice-draft__late" data-live-draft-late="">
                {NOT_IN_CHAT_LABEL}
              </span>
            ) : null}
          </p>
        ),
      )}
    </>
  );
}
