/**
 * THE LIVE DRAFT (voice round 11, S1): the grey owner bubble at the bottom of the chat that shows what the machine hears while the
 * person is still talking. It is a SCREEN-ONLY thing: the ferret only ever gets the final text, sent by the machine after the pause.
 *
 * One draft per turn, from the stream's own two feeds and nothing else:
 *   - a snapshot in state `hearing` opens an empty draft for its turn (drawn as "…");
 *   - each whole revision of the turn's words REPLACES the draft's text (a revision is the whole sentence so far, never a piece);
 *     the `final` one is the text that will be sent;
 *   - the turn ending `sent` pins the draft to its send id (`<streamId>:<turn>`), and the chat row with that id replaces it; an earlier
 *     turn whose words were held at a pause and joined into that send ends no turn of its own, so its draft goes when the send does;
 *   - the turn ending any other way (`dropped`, `failed`, `cancelled`, `heard`) removes it: the outcome sentence says what happened;
 *   - EXCEPT a turn the SPEAKER LOCK did not send (`dropped` with `other_speaker` or `speaker_unsure`): its words stay, marked
 *     `notSent` and drawn greyed with the reason, never as the person's message. Only the last {@link MAX_NOT_SENT} stay, and the
 *     next turn that sends takes them away (the call has moved on).
 * A turn that has ended never comes back from a late snapshot or revision, with one exception: a SENT turn still takes its final
 * words, because the `sent` ack can share a frame with the last final fragment and the final text must win over the interim one.
 */
import {
  type ClaimOutcome,
  SPEAKER_CLAIM_CODES,
  SPEAKER_DROP_CODES,
  type SpeakerDropCode,
  type StreamSnapshot,
} from '../../../contract/index.ts';

/** One turn's draft. */
export interface LiveDraft {
  readonly turn: number;
  /** The words so far: empty until the machine has any. */
  readonly text: string;
  /** The text is the machine's last word on the turn. */
  readonly final: boolean;
  /** Once the turn was sent: the id the chat row that replaces this draft carries. */
  readonly sendId?: string;
  /** Only a turn the speaker lock did not send: why. Its words are shown greyed and are never a message. */
  readonly notSent?: SpeakerDropCode;
  /** Only a not-sent turn whose "That was me" came to nothing: `expired` (the machine no longer holds it) or `failed` (the send did not go). */
  readonly unclaimed?: 'expired' | 'failed';
}

export interface DraftState {
  readonly drafts: readonly LiveDraft[];
  /** The newest turn that has ended: nothing at or below it is drawn again. -1 before any. */
  readonly ended: number;
}

export const NO_DRAFTS: DraftState = { drafts: [], ended: -1 };

/** The most drafts held at once: a sent one waits for its row, and a person does not speak faster than the rows arrive. */
const MAX_DRAFTS = 4;

/** The most not-sent (other voice) drafts shown: the last few, not all of what a television said. */
export const MAX_NOT_SENT = 2;

const isSpeakerDrop = (code: string | undefined): code is SpeakerDropCode =>
  code === SPEAKER_DROP_CODES.other || code === SPEAKER_DROP_CODES.unsure;

/** Keeps only the newest {@link MAX_NOT_SENT} not-sent drafts. */
const capNotSent = (drafts: readonly LiveDraft[]): readonly LiveDraft[] => {
  const extra = drafts.filter(draft => draft.notSent !== undefined).slice(0, -MAX_NOT_SENT);
  return extra.length === 0 ? drafts : drafts.filter(draft => !extra.includes(draft));
};

/** A draft the person claimed and the machine sent is a message now, not a "not sent" turn. */
const asSent = ({ notSent: _notSent, unclaimed: _unclaimed, ...rest }: LiveDraft, sendId: string): LiveDraft => ({
  ...rest,
  sendId,
});

const withDraft = (drafts: readonly LiveDraft[], next: LiveDraft): readonly LiveDraft[] => {
  const rest = drafts.filter(draft => draft.turn !== next.turn);
  return capNotSent([...rest, next].sort((a, b) => a.turn - b.turn).slice(-MAX_DRAFTS));
};

/** What a snapshot says: a turn is being heard, or the last turn ended. */
export function draftOnSnapshot(state: DraftState, snapshot: StreamSnapshot): DraftState {
  let { drafts, ended } = state;
  const last = snapshot.last;
  if (last !== undefined) {
    const mine = drafts.find(draft => draft.turn === last.turn);
    if (last.outcome === 'sent' && last.sendId !== undefined) {
      if (mine !== undefined) {
        if (mine.sendId !== last.sendId) drafts = withDraft(drafts, { ...mine, sendId: last.sendId });
      } else if (last.turn > ended) {
        // Sent before any words reached this screen: hold an empty draft so the final text, still on its way, has a bubble to land in.
        drafts = withDraft(drafts, { turn: last.turn, text: '', final: false, sendId: last.sendId });
      }
      // Words the machine held at a pause ("I want to check the" ...) are the start of this message, not a message of their own:
      // the turn that sent has them in its text, so an earlier turn that never got its own outcome is joined in and its bubble goes.
      const joined = drafts.filter(draft => draft.turn < last.turn && draft.sendId === undefined);
      if (joined.length > 0) drafts = drafts.filter(draft => !joined.includes(draft));
    } else if (last.outcome === 'dropped' && isSpeakerDrop(last.code)) {
      // Another voice (or too little to tell): the words stay, greyed. Words still on their way are applied by `draftOnWords`.
      const mine = drafts.find(draft => draft.turn === last.turn);
      if (mine?.notSent !== last.code && (mine !== undefined || last.turn > ended))
        drafts = withDraft(drafts, {
          turn: last.turn,
          text: mine?.text ?? '',
          final: mine?.final ?? false,
          notSent: last.code,
        });
    } else {
      drafts = drafts.filter(draft => draft.turn !== last.turn);
    }
    ended = Math.max(ended, last.turn);
  }
  for (const claim of snapshot.speaker?.claims ?? []) drafts = draftOnClaim(drafts, claim);
  if (snapshot.state === 'hearing' && snapshot.turn > ended && !drafts.some(draft => draft.turn === snapshot.turn))
    drafts = withDraft(drafts, { turn: snapshot.turn, text: '', final: false });
  return drafts === state.drafts && ended === state.ended ? state : { drafts, ended };
}

/**
 * What a whole revision of a turn's words says: they replace the draft's text. A turn that ended `dropped`/`failed` takes no more.
 * A SENT turn still takes its FINAL revision: the machine streams the final transcript in fragments and the `sent` outcome can share
 * a frame with the last one, so the final text arrives after the ack and must win over the interim words the bubble shows. Until the
 * chat row with the send id lands (the bubble is removed only then), the final is applied once; an interim one never.
 */
export function draftOnWords(
  state: DraftState,
  words: { readonly turn: number; readonly text: string; readonly final: boolean },
): DraftState {
  const mine = state.drafts.find(draft => draft.turn === words.turn);
  if (mine?.notSent !== undefined) {
    // The machine makes the words final before it drops the turn, and the two can share a frame: the final text wins, once.
    if (!words.final || (mine.final && mine.text === words.text)) return state;
    return { ...state, drafts: withDraft(state.drafts, { ...mine, text: words.text, final: true }) };
  }
  if (mine?.sendId !== undefined) {
    if (!words.final || (mine.final && mine.text === words.text)) return state;
    return { ...state, drafts: withDraft(state.drafts, { ...mine, text: words.text, final: true }) };
  }
  if (words.turn <= state.ended) return state;
  return { ...state, drafts: withDraft(state.drafts, { turn: words.turn, text: words.text, final: words.final }) };
}

/**
 * How a "That was me" ended (the snapshot repeats it, so each call is idempotent): `sent` pins the greyed draft to its send id like
 * any sent turn, so the chat row replaces it; anything else keeps the greyed words and says why nothing went. A turn with no
 * draft here (it left the screen) changes nothing.
 */
function draftOnClaim(drafts: readonly LiveDraft[], claim: ClaimOutcome): readonly LiveDraft[] {
  const mine = drafts.find(draft => draft.turn === claim.turn);
  if (mine === undefined) return drafts;
  if (claim.outcome === 'sent') {
    return claim.sendId === undefined || mine.sendId === claim.sendId
      ? drafts
      : withDraft(drafts, asSent(mine, claim.sendId));
  }
  const unclaimed = claim.code === SPEAKER_CLAIM_CODES.expired ? 'expired' : 'failed';
  return mine.notSent === undefined || mine.unclaimed === unclaimed
    ? drafts
    : withDraft(drafts, { ...mine, unclaimed });
}
