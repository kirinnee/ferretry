/**
 * THE PAGE'S HALF OF TALKING OVER THE FERRET, in one place (voice noise plan, N1). It owns the sound detector, the
 * pause-confirm-resume machine (`barge-confirm.ts`) and speech-wins (`speech-wins.ts`), feeds them what the stream says, and hands
 * every decision to the panel as one of four effects. Nothing here touches the page or the machine: the panel carries them out.
 *
 *   - `pause`   the reply goes quiet in place (the sound's own clock stops); nothing is said to the machine.
 *   - `resume`  it carries on from the same word: it was noise, and nothing was dropped.
 *   - `stop`    words proved it: today's cut (hush, the cut note, the rest of the turn dropped).
 *   - `interruptWork`  one real word, or a stop word, while the ferret works (the spoken reply is stopped with it).
 *
 * ONE REAL WORD interrupts the work (and the reply), except that words the text matcher (`splitEcho`) reads as the reply heard back
 * wait for three real words before the work is interrupted: it decides only WHEN the Esc happens, never what is sent or whether the
 * reply stops. A garbled echo of words the reply did not say ("blood rubber" over "flood") reads as a person: a declared gap.
 *
 * COLD ONSET (review 3423 r1). Before the canceller has found the delay, the reply comes back through the microphone and the
 * recogniser writes it down, often misheard ("Welcome.", "I look" over "I looked"). So a turn whose speech began in the reply's first
 * {@link COLD_MS} of sound (pauses not counted: nothing plays to learn from) keeps the old bar: two real words stop the reply, three
 * interrupt the work. And anywhere in a reply, ONE real word that IS a word of the reply being read (and no stop word) waits for a
 * second real word. A stop word still acts on one. Nothing sent changes: only when it acts. Measured with the real canceller and
 * recogniser by `tests/realworld/barge-echo.realworld.test.ts`.
 *
 * LOST TRUST (review 3423 fix 2). Later in a reply the canceller can lose trust and pass the reply's sound through as it was (no
 * `raw`), and the recogniser then writes the echo down as one or two words the reply did not say ("It's" over "I looked"). So
 * speech that began within a unit of such a unit (the machine places a turn up to a unit early) keeps the old bar too, once the
 * canceller has filtered this reply at all: one that never did (headphones, the browser took the echo out) is passing a microphone
 * with no echo in it, and the person keeps one word. The old bar is the rule before one real word, so this is never worse than it.
 *
 * THE REPLY BOUNDARY (review 3423 r2). A turn is judged on the sound of the reply it began over, taken when the machine places its
 * onset, so the next reply starting cannot clear a lost-trust or cold verdict before the turn's words arrive. And a replacement
 * reply (`replyStarted`, even with the reader never stopping) starts its own sound history: cold, never its predecessor's warmth.
 *
 * Words that are only the reply's own coming back through the microphone (`isEchoOf`) decide nothing: they neither stop the reply
 * nor interrupt the ferret's work, and the machine does not send them. A pause they started is given back by the confirm
 * machine's own timer, so an echo costs a moment of the reply, never the reply.
 *
 * TIME is counted in the 40 ms microphone units it is fed (they arrive in real time), so a paused or muted microphone never
 * makes a pause run out by itself; the panel releases a pause when the microphone goes away.
 */
import type { StreamSnapshot } from '../../../contract/index.ts';
import {
  countRealWords,
  hasStopWord,
  ECHO_TAIL_MS,
  ECHO_WORDS_KEPT,
  echoWordsOf,
  isEchoOf,
  splitEcho,
  UNIT_MS,
  wordsOf,
} from '../../../contract/index.ts';
import { createBargeInDetector, createSpeechCount } from './barge-in.ts';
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
   * `echo`: the echo the page's canceller expects is left in this unit (`MicUnit.echo`): while armed, sound under twice it never counts.
   * `raw`: the unit before the canceller, given only where the canceller changed it (`MicUnit.raw`).
   *
   * NEVER WORSE THAN NO CANCELLER. A baseline detector hears every unit exactly as it would with no canceller (`raw`, or the unit
   * itself; no echo claimed) and is never reset from outside. Barge-in fires only on a unit where it fires, so a path that makes no
   * pause without the canceller (a lost or changed path included) makes none with it. The canceller can only take a pause AWAY: a
   * unit counts toward it only when the baseline finds it loud AND, where the canceller changed it, the cleaned sound is loud too
   * (against its room and twice the echo expected), so that count never runs ahead of the baseline's. On a unit the canceller
   * passed through (a person talking over the reply sends it out of the way) the baseline's own fire stands, so the person is
   * heard on the same unit as with no canceller.
   */
  unit(
    samples: Int16Array,
    armed: boolean,
    working: boolean,
    sounding?: boolean,
    echo?: number,
    raw?: Int16Array,
  ): void;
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

export function createBargeWiring(effects: BargeEffects): BargeWiring {
  /** The cleaned sound: only its judgement of each unit (loud or not) is used. */
  const detector = createBargeInDetector();
  /** The detector with no canceller: the raw microphone, no echo claimed, never reset from outside. */
  const baseline = createBargeInDetector();
  /** Speech counted on units both judge loud; reset whenever the baseline fires, so it never runs ahead of it. */
  const count = createSpeechCount();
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
  /**
   * The replies heard, newest last (at most two): each one's unit of first sound, its units of sound so far, the unit its cold
   * start ended on (after {@link COLD_UNITS} of sound, or when it ended sooner), and the units passed after it filtered. A
   * replacement reply (`replyStarted`, the reader never stopping) starts a new one: it never inherits the last one's warm sound.
   */
  let sounds: Sound[] = [];
  /**
   * Each turn's reply sound, taken when the machine places its onset (review 3423 r2): the turn is judged on the history of the
   * reply it began over, which keeps growing while that reply plays, never on whichever reply is playing when its words come.
   */
  const turnSounds = new Map<number, Sound | undefined>();
  let hearing = false;
  let openTurn = 0;
  let working = false;
  /** The reply's sound ends (the reader stopped, or switched to another reading): the next sound is a new reply's, cold. */
  const endSound = (unit: number): void => {
    const sound = sounds.at(-1);
    if (hearing && sound !== undefined) sound.warmAt ??= unit;
    hearing = false;
  };
  const act = (action: BargeAction | undefined): void => {
    if (action === 'stop') replies.cut();
    if (action !== undefined) effects[action]();
  };
  return {
    unit(samples, armed, isWorking, sounding = armed, echo = 0, raw) {
      const unit = units;
      units += 1;
      const now = units * UNIT_MS;
      working = isWorking;
      replies.unit(armed);
      if (!armed) endSound(unit);
      else if (sounding && !hearing) {
        hearing = true;
        sounds = [...sounds.slice(-1), { first: unit, heard: 0, filtered: false, passed: new Set() }];
      }
      const sound = sounds.at(-1);
      if (hearing && sound !== undefined && sounding && !confirm.paused) {
        sound.heard += 1;
        if (sound.heard === COLD_UNITS) sound.warmAt = unit;
        if (raw !== undefined) sound.filtered = true;
        else if (sound.filtered) sound.passed.add(unit);
      }
      wins.observe({ working, openTurn });
      const baseFired = baseline.push(raw ?? samples, armed);
      detector.push(samples, armed, echo);
      const passed = raw === undefined;
      const loud = baseline.loud() && (passed || detector.loud());
      const counted = count.push(loud, armed);
      if (baseFired) count.reset();
      const fired = baseFired && (passed || counted);
      act(confirm.unit({ now, unit, armed, sounding, fired, loud }));
    },
    snapshot({ state, turn, began }) {
      openTurn = state === 'hearing' ? turn : turn + 1;
      if (began !== undefined) {
        confirm.began(turn, began);
        replies.began(turn, began);
        // The machine places a turn up to a unit early: the reply whose sound began by the unit after is the one it is over.
        turnSounds.delete(turn);
        turnSounds.set(
          turn,
          sounds.findLast(each => each.first <= began + 1),
        );
        if (turnSounds.size > TURNS_KEPT) turnSounds.delete(turnSounds.keys().next().value as number);
      }
    },
    replyStarted() {
      replies.startReply(units);
      endSound(units);
    },
    spoken: text => replies.spoken(text, units),
    words({ turn, text }) {
      wins.observe({ working, openTurn });
      // A stop word never reaches this filter as an echo (`isEchoOf`): it always goes on to stop the reply.
      const said = replies.of(turn);
      if (isEchoOf(text, said) || isLoneReplyWord(text, said)) return;
      const onset = replies.onset(turn);
      const sound = turnSounds.get(turn);
      const cold =
        onset !== undefined &&
        sound !== undefined &&
        onset >= sound.first &&
        (onset < (sound.warmAt ?? units) ||
          [onset - 1, onset, onset + 1].some(each => sound?.passed.has(each) === true));
      if (!cold || hasStopWord(text) || countRealWords(text) >= COLD_STOP_WORDS) act(confirm.words(turn, text));
      // The text matcher only decides WHEN the work is interrupted: words that may be the reply heard back wait for three real words.
      const split = splitEcho(text, replies.readOf(turn));
      wins.words(
        turn,
        text,
        cold || split.verdict === 'echo' || (split.verdict === 'mixed' && countRealWords(split.kept) === 0),
      );
    },
    release: () => act(confirm.release()),
  };
}

interface Sound {
  readonly first: number;
  heard: number;
  warmAt?: number;
  filtered: boolean;
  /** Units passed after it filtered. */
  readonly passed: Set<number>;
}

/** The reply's first sound the canceller cannot yet have learned from (it searches after 0.75 s of it and trusts after more). */
const COLD_MS = 2_000;
const COLD_UNITS = COLD_MS / UNIT_MS;
/** Real words that stop the reply in its cold start: the bar before one real word. */
const COLD_STOP_WORDS = 2;

/** One real word, no stop word, and that word is one the reply said: the reply's own word heard back before the canceller found it. */
function isLoneReplyWord(text: string, said: readonly string[]): boolean {
  if (hasStopWord(text) || countRealWords(text) !== 1) return false;
  const word = wordsOf(text).find(each => countRealWords(each) === 1);
  return word !== undefined && said.includes(word);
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
  let replies: { readonly from: number; words: readonly string[]; read: readonly string[] }[] = [];
  /** The next text read starts a new reply. */
  let ended = true;
  /** Units since the reader last read, and whether it was reading at the last unit. */
  let quiet = 0;
  let reading = false;
  const onsets = new Map<number, number>();
  const replyOf = (turn: number) => {
    const onset = onsets.get(turn);
    return onset === undefined ? replies.at(-1) : replies.findLast(each => each.from <= onset);
  };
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
      replies = [...replies.slice(-1), { from: unit, words: [], read: [] }];
      ended = false;
    },
    began(turn: number, unit: number): void {
      onsets.delete(turn);
      onsets.set(turn, unit);
      if (onsets.size > TURNS_KEPT) onsets.delete(onsets.keys().next().value as number);
    },
    spoken(text: string, unit: number): void {
      quiet = 0;
      if (ended || replies.length === 0) replies = [...replies.slice(-1), { from: unit, words: [], read: [] }];
      ended = false;
      const newest = replies.at(-1);
      if (newest === undefined) return;
      newest.words = [...newest.words, ...wordsOf(text)].slice(-ECHO_WORDS_KEPT);
      newest.read = [...newest.read, ...echoWordsOf(text)].slice(-ECHO_WORDS_KEPT);
    },
    /** The words of the reply being read when `turn`'s speech began (the newest, when the machine has not placed it). */
    of: (turn: number): readonly string[] => replyOf(turn)?.words ?? [],
    /** The same words as the text matcher reads them (numbers as one value, names with their capital). */
    readOf: (turn: number): readonly string[] => replyOf(turn)?.read ?? [],
    /** The microphone unit in which `turn`'s speech began, when the machine placed it. */
    onset: (turn: number): number | undefined => onsets.get(turn),
  };
}
