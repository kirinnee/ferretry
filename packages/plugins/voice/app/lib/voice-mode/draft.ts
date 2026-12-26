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
 *   - WORDS THE MACHINE HOLDS (an unfinished sentence, or a turn too short to tell, V3) are ONE "not sent yet" bubble that GROWS:
 *     the stream is `listening` and the turn has no outcome, so its draft is marked `held`; the next turn that begins takes the
 *     held words into its own draft (`lead`) and the held draft goes, so there is never a stack of fragments. When the joined
 *     words send, that draft is the message; when the wait runs out the turn ends `dropped` and it stays ONE greyed bubble. A
 *     turn of another voice that is dropped while words are held gives them back (the held bubble) and keeps only its own words greyed.
 * The held words the daemon EXPIRES (dropped `speaker_unsure`) while a later turn already took them as its lead are greyed whatever
 * `ended` says (an other voice's turn between them and the caller's Stop raised it) and leave that turn, so its settle never gives them back.
 * A turn that has ended never comes back from a late snapshot or revision, with one exception: a SENT turn still takes its final
 * words, because the `sent` ack can share a frame with the last final fragment and the final text must win over the interim one.
 */
import {
  type ClaimOutcome,
  SPEAKER_CLAIM_CODES,
  ECHO_DROP_CODE,
  LEVEL_DROP_CODE,
  type NotSentCode,
  SPEAKER_DROP_CODES,
  type StreamSnapshot,
  type TurnOutcome,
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
  readonly notSent?: NotSentCode;
  /** Only a not-sent turn whose "That was me" came to nothing: `expired` (the machine no longer holds it) or `failed` (the send did not go). */
  readonly unclaimed?: 'expired' | 'failed';
  /** The machine holds these words (stream listening, no outcome): drawn as ONE "not sent yet" message. */
  readonly held?: true;
  /**
   * When this screen first drew the turn (epoch ms, this device's clock), stamped by the call's panel, never by the reducer: a message
   * with the turn's words that landed after this is the turn's message even when no send id ties them (`live-draft.tsx`).
   */
  readonly seenAt?: number;
  /** The words held before this turn began, taken into this draft (`text` is `lead.text` and this turn's own `own` words). */
  readonly lead?: { readonly turn: number; readonly text: string };
  /** With a `lead`: the turn's own words as the machine sent them (its `text` is these, joined to the lead's). */
  readonly own?: string;
}

export interface DraftState {
  readonly drafts: readonly LiveDraft[];
  /** The newest turn that has ended: nothing at or below it is drawn again. -1 before any. */
  readonly ended: number;
  /** The turn the last snapshot said the machine was only listening in (a turn with words and no outcome there is held). */
  readonly listening?: number;
  /** The turns the machine held with the words of earlier turns joined into them (state, not text): a drop of one of these is the hold running out, which takes the joined words with it. */
  readonly heldTurns?: readonly number[];
  /** The turns of the not-sent drafts in the order their OUTCOMES arrived, oldest first: the cap evicts by this, never by turn number (drafts stay in turn order for the screen). */
  readonly notSentOrder?: readonly number[];
}

export const NO_DRAFTS: DraftState = { drafts: [], ended: -1 };

/** The most drafts held at once: a sent one waits for its row, and a person does not speak faster than the rows arrive. */
const MAX_DRAFTS = 4;

/** The most not-sent (other voice) drafts shown: the last few, not all of what a television said. */
export const MAX_NOT_SENT = 2;

/** A refused turn the person can claim: the lock's two codes, and the reply's own words when the machine kept them. */
const notSentCodeOf = (last: TurnOutcome): NotSentCode | undefined =>
  last.code === SPEAKER_DROP_CODES.other || last.code === SPEAKER_DROP_CODES.unsure || last.code === LEVEL_DROP_CODE
    ? last.code
    : last.code === ECHO_DROP_CODE && last.claimable === true
      ? ECHO_DROP_CODE
      : undefined;

/**
 * Keeps only the {@link MAX_NOT_SENT} not-sent drafts whose outcomes arrived LAST. The held words the daemon expires after two other
 * voices were rejected have the lowest turn number and the newest outcome: they are the ones the person can still claim.
 */
function capNotSent(previous: DraftState, next: DraftState): DraftState {
  const now = next.drafts.filter(draft => draft.notSent !== undefined).map(draft => draft.turn);
  const before = (previous.notSentOrder ?? []).filter(turn => now.includes(turn));
  const arrived = [...before, ...now.filter(turn => !before.includes(turn))];
  const keep = arrived.slice(-MAX_NOT_SENT);
  const drafts =
    arrived.length <= MAX_NOT_SENT
      ? next.drafts
      : next.drafts.filter(draft => draft.notSent === undefined || keep.includes(draft.turn));
  const { notSentOrder: _order, ...rest } = next;
  const same =
    keep.length === (previous.notSentOrder ?? []).length &&
    keep.every((turn, at) => turn === previous.notSentOrder?.[at]);
  const order = same ? previous.notSentOrder : keep;
  return drafts === next.drafts && order === next.notSentOrder
    ? next
    : { ...rest, drafts, ...(order === undefined || order.length === 0 ? {} : { notSentOrder: order }) };
}

/** A draft that is a message (or greyed) is no longer held, and has taken what it joined into its text. */
const settled = ({ held: _held, lead: _lead, own: _own, ...rest }: LiveDraft): LiveDraft => rest;

/** A draft the person claimed and the machine sent is a message now, not a "not sent" turn. */
const asSent = ({ notSent: _notSent, unclaimed: _unclaimed, ...rest }: LiveDraft, sendId: string): LiveDraft => ({
  ...settled(rest),
  sendId,
});

/** The text of a draft that took held words in: the turn's own words after them (the machine joins them itself once it holds again). */
const joinedText = (lead: LiveDraft['lead'], own: string): string =>
  lead === undefined || own === '' || own.startsWith(lead.text)
    ? own === '' && lead !== undefined
      ? lead.text
      : own
    : `${lead.text} ${own}`;

/**
 * A turn the lock dropped, with `own` words (none yet: `''`). `joined`: the machine itself had held this turn with the held words in
 * it (the hold ran out and dropped the whole joined turn), so they stay joined; otherwise the turn is another voice's alone (whatever its
 * words open with), the held words are a bubble again and only the turn's own words are greyed.
 */
function dropped(
  drafts: readonly LiveDraft[],
  mine: LiveDraft | undefined,
  turn: number,
  own: string,
  final: boolean,
  notSent: NotSentCode,
  joined: boolean,
): readonly LiveDraft[] {
  const lead = mine?.lead;
  const rest = drafts.filter(draft => draft !== mine);
  if (lead !== undefined && !joined)
    return withDraft(withDraft(rest, { turn: lead.turn, text: lead.text, final: false, held: true }), {
      turn,
      text: own,
      final,
      notSent,
      ...(own === '' ? { lead } : {}),
    });
  return withDraft(rest, { turn, text: own === '' ? (mine?.text ?? '') : own, final, notSent });
}

/**
 * The daemon dropped held words that a LATER turn already took as its lead (the caller's Stop over the reply expires them before it
 * settles the stop turn, and an other voice's turn may sit in between, so `ended` is already past them): grey them, claimable, and
 * strip them from the turn that carried them so its settle can never give them back as a live hold. Whatever `ended` says.
 */
function expireLead(drafts: readonly LiveDraft[], holder: LiveDraft, notSent: NotSentCode): readonly LiveDraft[] {
  const lead = holder.lead;
  if (lead === undefined) return drafts;
  const own = holder.own ?? '';
  const { lead: _lead, own: _own, held: _held, ...rest } = holder;
  const kept: LiveDraft =
    own === '' ? { ...rest, text: '' } : { ...rest, text: own, ...(holder.held === true ? { held: true } : {}) };
  return withDraft(withDraft(drafts, kept), { turn: lead.turn, text: lead.text, final: false, notSent });
}

/** The draft of the turn that begins: the held words, if any, are its start and their draft goes (ONE bubble, growing). */
function startDraft(drafts: readonly LiveDraft[], turn: number): readonly LiveDraft[] {
  const before = drafts.findLast(draft => draft.held === true && draft.turn < turn);
  const rest = drafts.filter(draft => draft !== before);
  return withDraft(
    rest,
    before === undefined
      ? { turn, text: '', final: false }
      : { turn, text: before.text, final: false, lead: { turn: before.turn, text: before.text } },
  );
}

/** The draft of the turn the machine is only listening in, if it has words and no outcome: held. */
const markHeld = (drafts: readonly LiveDraft[], listening: number | undefined): readonly LiveDraft[] => {
  const at = drafts.findIndex(
    draft =>
      draft.turn === listening &&
      draft.held !== true &&
      !draft.final &&
      draft.text !== '' &&
      draft.sendId === undefined &&
      draft.notSent === undefined,
  );
  return at === -1 ? drafts : drafts.map((draft, index) => (index === at ? { ...draft, held: true } : draft));
};

/** The turn the stream is listening in, when its draft is now held and has words of its own to hold (a turn that is only the held lead holds nothing new). */
const heldTurnOf = (drafts: readonly LiveDraft[], listening: number | undefined): number | undefined =>
  drafts.find(
    draft => draft.turn === listening && draft.held === true && (draft.lead === undefined || (draft.own ?? '') !== ''),
  )?.turn;

const withHeldTurn = (turns: readonly number[] | undefined, turn: number | undefined): readonly number[] | undefined =>
  turn === undefined || turns?.includes(turn) === true ? turns : [...(turns ?? []), turn].slice(-MAX_DRAFTS);

const withDraft = (drafts: readonly LiveDraft[], next: LiveDraft): readonly LiveDraft[] => {
  const rest = drafts.filter(draft => draft.turn !== next.turn);
  return [...rest, next].sort((a, b) => a.turn - b.turn).slice(-MAX_DRAFTS);
};

/** What a snapshot says: a turn is being heard, or the last turn ended. */
export const draftOnSnapshot = (state: DraftState, snapshot: StreamSnapshot): DraftState =>
  capNotSent(state, snapshotDrafts(state, snapshot));

function snapshotDrafts(state: DraftState, snapshot: StreamSnapshot): DraftState {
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
    } else if (last.outcome === 'dropped' && notSentCodeOf(last) !== undefined) {
      const refusedAs = notSentCodeOf(last) as NotSentCode;
      // Another voice (or too little to tell): the words stay, greyed. Words still on their way are applied by `draftOnWords`.
      const mine = drafts.find(draft => draft.turn === last.turn);
      const holder = mine === undefined ? drafts.find(draft => draft.lead?.turn === last.turn) : undefined;
      if (holder !== undefined) drafts = expireLead(drafts, holder, refusedAs);
      else if (mine?.sendId === undefined && mine?.notSent !== refusedAs && (mine !== undefined || last.turn > ended))
        drafts = dropped(
          drafts,
          mine,
          last.turn,
          mine?.own ?? (mine?.lead === undefined ? (mine?.text ?? '') : ''),
          mine?.final ?? false,
          refusedAs,
          state.heldTurns?.includes(last.turn) === true,
        );
    } else {
      drafts = drafts.filter(draft => draft.turn !== last.turn);
      // The machine still holds the lead unless the turn's words were already final: then the whole joined transcript went to delivery
      // (cancelled or failed after it) and is the machine's, kept words included, never a live hold again.
      const delivered = mine?.final === true && last.outcome !== 'dropped';
      // ...and only while it still holds it: when the daemon already expired the held words (the caller's Stop over the reply drops them
      // before it settles the stop turn), their draft is greyed and claimable, and a live hold would overwrite it with a phantom.
      const expired = (lead: number): boolean =>
        drafts.some(draft => draft.turn === lead && draft.notSent !== undefined);
      if (mine?.lead !== undefined && !delivered && !expired(mine.lead.turn))
        drafts = withDraft(drafts, { turn: mine.lead.turn, text: mine.lead.text, final: false, held: true });
    }
    ended = Math.max(ended, last.turn);
  }
  for (const claim of snapshot.speaker?.claims ?? []) drafts = draftOnClaim(drafts, claim);
  if (snapshot.state === 'hearing' && snapshot.turn > ended && !drafts.some(draft => draft.turn === snapshot.turn))
    drafts = startDraft(drafts, snapshot.turn);
  const listening = snapshot.state === 'listening' ? snapshot.turn : undefined;
  drafts = markHeld(drafts, listening);
  const heldTurns = withHeldTurn(state.heldTurns, heldTurnOf(drafts, listening));
  return drafts === state.drafts &&
    ended === state.ended &&
    listening === state.listening &&
    heldTurns === state.heldTurns
    ? state
    : {
        drafts,
        ended,
        ...(listening === undefined ? {} : { listening }),
        ...(heldTurns === undefined ? {} : { heldTurns }),
      };
}

/**
 * What a whole revision of a turn's words says: they replace the draft's text. A turn that ended `dropped`/`failed` takes no more.
 * A SENT turn still takes its FINAL revision: the machine streams the final transcript in fragments and the `sent` outcome can share
 * a frame with the last one, so the final text arrives after the ack and must win over the interim words the bubble shows. Until the
 * chat row with the send id lands (the bubble is removed only then), the final is applied once; an interim one never.
 */
export const draftOnWords = (
  state: DraftState,
  words: { readonly turn: number; readonly text: string; readonly final: boolean },
): DraftState => capNotSent(state, wordsDrafts(state, words));

function wordsDrafts(
  state: DraftState,
  words: { readonly turn: number; readonly text: string; readonly final: boolean },
): DraftState {
  const mine = state.drafts.find(draft => draft.turn === words.turn);
  if (mine?.notSent !== undefined) {
    // The machine makes the words final before it drops the turn, and the two can share a frame: the final text wins, once.
    if (!words.final || (mine.final && mine.text === words.text)) return state;
    if (mine.lead !== undefined)
      return {
        ...state,
        drafts: dropped(
          state.drafts,
          mine,
          words.turn,
          words.text,
          true,
          mine.notSent,
          state.heldTurns?.includes(words.turn) === true,
        ),
      };
    return { ...state, drafts: withDraft(state.drafts, { ...settled(mine), text: words.text, final: true }) };
  }
  if (mine?.sendId !== undefined) {
    if (!words.final || (mine.final && mine.text === words.text)) return state;
    return { ...state, drafts: withDraft(state.drafts, { ...settled(mine), text: words.text, final: true }) };
  }
  if (words.turn <= state.ended) return state;
  const base = mine === undefined ? startDraft(state.drafts, words.turn) : state.drafts;
  const lead = mine === undefined ? base.find(draft => draft.turn === words.turn)?.lead : mine.lead;
  const text = joinedText(lead, words.text);
  const draft = {
    turn: words.turn,
    text,
    final: words.final,
    ...(lead === undefined ? {} : { lead, own: words.text }),
  };
  const drafts = markHeld(withDraft(base, draft), state.listening);
  const heldTurns = withHeldTurn(state.heldTurns, heldTurnOf(drafts, state.listening));
  return { ...state, drafts, ...(heldTurns === undefined ? {} : { heldTurns }) };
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
