/**
 * THE PAGE'S HALF OF TALKING OVER THE FERRET, in one place (voice noise plan, N1). It owns the sound detector, the
 * pause-confirm-resume machine (`barge-confirm.ts`) and speech-wins (`speech-wins.ts`), feeds them what the stream says, and hands
 * every decision to the panel as one of four effects. Nothing here touches the page or the machine: the panel carries them out.
 *
 *   - `pause`   the reply goes quiet in place (the sound's own clock stops); nothing is said to the machine.
 *   - `resume`  it carries on from the same word: it was noise, and nothing was dropped.
 *   - `stop`    words proved it: today's cut (hush, the cut note, the rest of the turn dropped).
 *   - `interruptWork`  three real words, or a stop word, while the ferret works (the spoken reply is stopped with it).
 *
 * With `ECHO_TEXT_ACTS` on, words that are only the reply's own coming back through the microphone (`splitEcho`) decide nothing: they neither stop the reply
 * nor interrupt the ferret's work, and the machine does not send them. A pause they started is given back by the confirm
 * machine's own timer, so an echo costs a moment of the reply, never the reply. Words that are the reply's AND the person's
 * ("mixed") are read without the reply's: only the person's own words decide.
 *
 * TIME is counted in the 40 ms microphone units it is fed (they arrive in real time), so a paused or muted microphone never
 * makes a pause run out by itself; the panel releases a pause when the microphone goes away.
 */
import type { StreamSnapshot } from '../../../contract/index.ts';
import {
  ECHO_TAIL_MS,
  ECHO_TEXT_ACTS,
  ECHO_WORDS_KEPT,
  type EchoSplit,
  UNIT_MS,
  echoWordsOf,
  splitEcho,
} from '../../../contract/index.ts';
import { createBargeInDetector } from './barge-in.ts';
import { type BargeAction, createBargeConfirm } from './barge-confirm.ts';
import { createSpeechWins } from './speech-wins.ts';

export interface BargeEffects {
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: () => void;
  readonly interruptWork: () => void;
}

export interface BargeWiring {
  /**
   * One unit of the microphone as the machine hears it: EVERY unit the stream sends, in order, from its first, so the count here is
   * the machine's (a snapshot's `began` is a unit number on it). `armed`: the machine's voice is reading (from before its first sound).
   * `working`: the ferret is. `sounding`: the reply's sound is actually in the player (left out, the same as `armed`).
   */
  unit(samples: Int16Array, armed: boolean, working: boolean, sounding?: boolean): void;
  /**
   * The machine's latest snapshot: which turn is open (speech-wins), and in which microphone unit its speech began (whose
   * words count as talking over the reply, `barge-confirm.ts`).
   */
  snapshot(snapshot: Pick<StreamSnapshot, 'state' | 'turn' | 'began'>): void;
  /** The text of a piece of the reply that is being played: its words are what an echo is compared with. */
  spoken(text: string): void;
  /**
   * A new reply begins now (the machine's voice switched to another reading, which no microphone unit need see): its echo memory
   * starts empty, so only its own words count. The old reply's words stay for a turn that was already in flight.
   */
  replyStarted(): void;
  /** A whole revision of the open turn's words. */
  words(words: { readonly turn: number; readonly text: string }): void;
  /** Gives a pause back (the stream or the microphone went away). */
  release(): void;
}

/** `echoActs`: whether the echo check decides anything ({@link ECHO_TEXT_ACTS}); a parameter only so a test can turn it on. */
export function createBargeWiring(effects: BargeEffects, echoActs: boolean = ECHO_TEXT_ACTS): BargeWiring {
  const detector = createBargeInDetector();
  const confirm = createBargeConfirm();
  /** The words the replies said, per reply (newest last): the one being read and, until it ends, the one cut before it. */
  const replies = createHeardReplies();
  const wins = createSpeechWins(() => {
    effects.interruptWork();
    // The turn is being stopped: whatever it still had to say is dropped with it.
    replies.cut();
    effects.stop();
  });
  /** How many microphone units have been fed: the next one's number on the count the machine's `began` is in. */
  let units = 0;
  let openTurn = 0;
  let working = false;
  /** The last words compared, against which reply, and the answer: a revision that changed nothing is not compared again. */
  let compared: { readonly text: string; readonly reply: readonly string[]; readonly split: EchoSplit } | undefined;
  const act = (action: BargeAction | undefined): void => {
    if (action === 'stop') replies.cut();
    if (action !== undefined) effects[action]();
  };
  return {
    unit(samples, armed, isWorking, sounding = armed) {
      const unit = units;
      units += 1;
      const now = units * UNIT_MS;
      working = isWorking;
      replies.unit(armed);
      wins.observe({ working, openTurn });
      const fired = detector.push(samples, armed);
      act(confirm.unit({ now, unit, armed, sounding, fired, loud: detector.loud() }));
    },
    snapshot({ state, turn, began }) {
      openTurn = state === 'hearing' ? turn : turn + 1;
      if (began !== undefined) {
        confirm.began(turn, began);
        replies.began(turn, began);
      }
    },
    replyStarted: () => replies.startReply(units),
    spoken: text => replies.spoken(text, units),
    words({ turn, text }) {
      wins.observe({ working, openTurn });
      // The echo check decides nothing while `ECHO_TEXT_ACTS` is off, and is then not even run (it costs main-thread time).
      // On, a stop word outside the echo is the person's (`splitEcho`): it always goes on to stop the reply.
      let own = text;
      if (echoActs) {
        const reply = replies.of(turn);
        const split = compared?.text === text && compared.reply === reply ? compared.split : splitEcho(text, reply);
        compared = { text, reply, split };
        if (split.verdict === 'echo') return;
        if (split.verdict === 'mixed') own = split.kept;
      }
      act(confirm.words(turn, own));
      wins.words(turn, own);
    },
    release: () => act(confirm.release()),
  };
}

/** How many turns' onsets are remembered: words only ever arrive for the newest one or two. */
const TURNS_KEPT = 8;

/**
 * The reply words the page heard read, PER REPLY (review 3378, 3). A turn is compared with the reply that was being read when its
 * speech began, so a replacement never inherits the cut reply's words, while the turn that was in flight when it was cut (and its
 * tail) still sees them. A reply ends when this page stops it, or when the reader stops; the words are forgotten
 * {@link ECHO_TAIL_MS} after the reader stopped. Time is counted in the microphone units it is fed.
 */
function createHeardReplies() {
  /** The newest last; at most two: the one being read and the one cut before it. */
  let replies: { readonly from: number; words: readonly string[] }[] = [];
  /** The next text read starts a new reply. */
  let ended = true;
  /** Units since the reader last read, and whether it was reading at the last unit. */
  let quiet = 0;
  let reading = false;
  const onsets = new Map<number, number>();
  return {
    unit(armed: boolean): void {
      // The reader stopping ends the reply (text that arrives before it starts belongs to the reply it starts).
      if (reading && !armed) ended = true;
      reading = armed;
      quiet = armed ? 0 : quiet + 1;
      if (quiet * UNIT_MS > ECHO_TAIL_MS) replies = [];
    },
    cut(): void {
      ended = true;
    },
    /** A new reply starts at `unit`, empty: the words it says are its own. */
    startReply(unit: number): void {
      quiet = 0;
      replies = [...replies.slice(-1), { from: unit, words: [] }];
      ended = false;
    },
    began(turn: number, unit: number): void {
      onsets.delete(turn);
      onsets.set(turn, unit);
      if (onsets.size > TURNS_KEPT) onsets.delete(onsets.keys().next().value as number);
    },
    spoken(text: string, unit: number): void {
      quiet = 0;
      if (ended || replies.length === 0) replies = [...replies.slice(-1), { from: unit, words: [] }];
      ended = false;
      const newest = replies.at(-1);
      if (newest !== undefined) newest.words = [...newest.words, ...echoWordsOf(text)].slice(-ECHO_WORDS_KEPT);
    },
    /** The words of the reply being read when `turn`'s speech began (the newest, when the machine has not placed it). */
    of(turn: number): readonly string[] {
      const onset = onsets.get(turn);
      const reply = onset === undefined ? replies.at(-1) : replies.findLast(each => each.from <= onset);
      return reply?.words ?? [];
    },
  };
}
