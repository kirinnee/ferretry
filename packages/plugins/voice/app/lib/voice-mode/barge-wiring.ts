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
 * Words that are only the reply's own coming back through the microphone (`isEchoOf`) decide nothing: they neither stop the reply
 * nor interrupt the ferret's work, and the machine does not send them. A STOP WORD THE REPLY ITSELF IS SAYING (review 3423 fix 4:
 * "no" heard while the reply says "no") never counts either. For a SHORT turn (nothing but stop words and fillers: the person's
 * "Stop." or "Wait.") that holds ONLY if the whole of the turn's speech, taken from where the machine placed its start to the last
 * loud unit the page itself captured (the span), lies inside the moment the reply was saying that word (the word clock's audible
 * place, `word-clock.ts`) widened by {@link STOP_ECHO_WINDOW_MS} each side. Anywhere else in the reply's text it decides nothing,
 * so a person's "Stop." is never lost to a story that says "stop" a few sentences on, and no per-word guess ever decides: a span
 * that reaches outside is the person. A LONGER turn is judged exactly as 3423 judged it: a stop word the reply said is taken out
 * of the words first, and what is left is judged as any words are
 * (`isEchoOf`, then two real words stop the reply and three interrupt the work), so the reply's own "Hold on" or "No, that is
 * fine" coming back acts on nothing a person's words would not. A pause they started is given back by the confirm
 * machine's own timer, so an echo costs a moment of the reply, never the reply.
 *
 * TIME is counted in the 40 ms microphone units it is fed (they arrive in real time), so a paused or muted microphone never
 * makes a pause run out by itself; the panel releases a pause when the microphone goes away.
 */
import type { SampleCut, StreamSnapshot } from '../../../contract/index.ts';
import {
  ECHO_TAIL_MS,
  ECHO_WORDS_KEPT,
  UNIT_MS,
  hasStopWord,
  isBackchannel,
  isEchoOf,
  wordsOf,
} from '../../../contract/index.ts';
import { createBargeInDetector, createSpeechCount } from './barge-in.ts';
import { type BargeAction, createBargeConfirm } from './barge-confirm.ts';
import { createSpeechWins } from './speech-wins.ts';
import { createWordClock, type SoundingWords } from './word-clock.ts';
import type { LineWordsEvent } from '../stream/voice-stream.ts';

/**
 * How far either side of the reply's saying of a stop word the heard speech may reach and still be its echo (ms).
 * The rig's own data (a person alone, through the OS loop) puts the first loud unit 96-120 ms after the sound, and the machine
 * places a turn's start on the first loud unit; a spoken stop word is 300-450 ms long. The place is already the audible
 * one (output latency taken out), so what is left is that loop and the start's estimate: half a second covers both, and speech
 * that begins a second or more before the reply says its word (a person's real "Stop." over a reply that says "stop" elsewhere)
 * is outside it.
 */
const STOP_ECHO_WINDOW_MS = 500;
/** The longest quiet inside one stretch of speech (ms): the gap between the words of one short turn. */
const SPAN_GAP_MS = 600;
/** How long the reply's audible words are kept (ms): a turn's words arrive up to a few seconds after it began. */
const TRAIL_MS = 12_000;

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
   * `place`: where the person's ears were in the reply's sound WHEN THE UNIT WAS CAPTURED (`MicUnit.place`, stamped before the
   * encode and carried through it): never read from the player here, since a unit can be delivered long after it was heard.
   * Left out, nothing was said then.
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
    place?: SampleCut,
  ): void;
  /**
   * The machine's latest snapshot: which turn is open (speech-wins), and in which microphone unit its speech began (whose
   * words count as talking over the reply, `barge-confirm.ts`).
   */
  snapshot(snapshot: Pick<StreamSnapshot, 'state' | 'turn' | 'began'>): void;
  /**
   * The text of a piece of the reply that is being played: its words are what an echo is compared with. `timed` (the same piece
   * with where each word starts in its sound) feeds the word clock: what makes a stop word the reply's own, and only then.
   */
  spoken(text: string, timed?: LineWordsEvent): void;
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
  /** The word clock of the lines the machine speaks, and the word it was saying at each unit its sound was heard, oldest first. */
  const clock = createWordClock();
  const trail: { readonly unit: number; readonly said: SoundingWords }[] = [];
  /** The units the person's sound was loud in (after the canceller), oldest first: where a turn's speech ends. */
  const louds: number[] = [];
  /** The last unit that carried the reply's sound: a longer turn's stop words count as the reply's only while it can be heard. */
  let heardAt = Number.NEGATIVE_INFINITY;
  let openTurn = 0;
  let working = false;
  const act = (action: BargeAction | undefined): void => {
    if (action === 'stop') replies.cut();
    if (action !== undefined) effects[action]();
  };
  return {
    unit(samples, armed, isWorking, sounding = armed, echo = 0, raw, place) {
      const unit = units;
      units += 1;
      const now = units * UNIT_MS;
      working = isWorking;
      if (sounding) heardAt = units;
      const said = sounding ? clock.at(place) : undefined;
      if (said !== undefined) trail.push({ unit, said });
      while ((trail[0]?.unit ?? units) < units - TRAIL_MS / UNIT_MS) trail.shift();
      while ((louds[0] ?? units) < units - TRAIL_MS / UNIT_MS) louds.shift();
      replies.unit(armed);
      wins.observe({ working, openTurn });
      const baseFired = baseline.push(raw ?? samples, armed);
      detector.push(samples, armed, echo);
      const passed = raw === undefined;
      const loud = baseline.loud() && (passed || detector.loud());
      if (loud) louds.push(unit);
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
      }
    },
    replyStarted: () => replies.startReply(units),
    spoken(text, timed) {
      replies.spoken(text, units);
      if (timed !== undefined) clock.add(timed);
    },
    words({ turn, text }) {
      wins.observe({ working, openTurn });
      const said = replies.of(turn);
      const began = replies.onsetOf(turn);
      let judged = text;
      if (hasStopWord(text) && onlyStopsAndFillers(text)) {
        // A SHORT turn: its speech is all one stop word's time. It is the reply's own only if the reply was saying that word then.
        if (began !== undefined && isOwnWord(trail, text, began, spanEnd(louds, began))) return;
      } else if ((units - heardAt) * UNIT_MS <= ECHO_TAIL_MS) {
        // A longer turn is judged as 3423 judged it (nothing here guesses where in the turn a word was): only a reply the person
        // can be hearing now (its sound, or the tail after it) can be saying a stop word.
        judged = withoutSaidStops(text, said);
      }
      // A stop word never reaches this filter as an echo (`isEchoOf`): one the reply is not saying always goes on to stop it.
      if (isEchoOf(judged, said)) return;
      act(confirm.words(turn, judged));
      wins.words(turn, judged);
    },
    release: () => act(confirm.release()),
  };
}

/** The words of `text` that are stop words (or the two words of a stop phrase), and the words that are not. */
function splitStops(text: string): { readonly stops: readonly string[]; readonly rest: readonly string[] } {
  const words = wordsOf(text);
  const stops: string[] = [];
  const rest: string[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] ?? '';
    const next = words[at + 1];
    if (next !== undefined && !hasStopWord(word) && !hasStopWord(next) && hasStopWord(`${word} ${next}`)) {
      stops.push(word, next);
      at += 1;
    } else if (hasStopWord(word)) stops.push(word);
    else rest.push(word);
  }
  return { stops, rest };
}

/** Whether the turn is only stop words and fillers ("Stop.", "um uh hmm stop"): the case where the whole speech is one word's time. */
function onlyStopsAndFillers(text: string): boolean {
  const { rest } = splitStops(text);
  return rest.length === 0 || isBackchannel(rest.join(' '));
}

/**
 * The last unit of the stretch of loud sound that starts at `began`: it goes on while the next loud unit is within
 * {@link SPAN_GAP_MS} of the last. This is the page's own capture, never an estimate of where a word fell.
 */
function spanEnd(louds: readonly number[], began: number): number {
  let end = began;
  for (const unit of louds) {
    if (unit <= end) continue;
    if ((unit - end) * UNIT_MS > SPAN_GAP_MS) break;
    end = unit;
  }
  return end;
}

/**
 * Whether the whole speech of a short turn (units `began` to `end`) lies inside a moment the reply was saying one of its stop
 * words, widened by {@link STOP_ECHO_WINDOW_MS} each side: only then is it the reply coming back. A word the turn may have said
 * anywhere in a longer span is NOT taken for the reply's: no guess of where in the span it fell decides it, so a span that
 * reaches outside is the person. Stretches of the reply's saying that are close enough for their windows to meet are one.
 */
function isOwnWord(
  trail: readonly { readonly unit: number; readonly said: SoundingWords }[],
  text: string,
  began: number,
  end: number,
): boolean {
  const stops = new Set(splitStops(text).stops);
  const reach = STOP_ECHO_WINDOW_MS / UNIT_MS;
  const stretches: { from: number; to: number }[] = [];
  for (const { unit, said } of trail) {
    if (!said.words.some(word => stops.has(word))) continue;
    const last = stretches.at(-1);
    if (last !== undefined && unit - last.to <= 2 * reach) last.to = unit;
    else stretches.push({ from: unit, to: unit });
  }
  return stretches.some(({ from, to }) => began >= from - reach && end <= to + 1 + reach);
}

/**
 * The words with every stop word or stop phrase the reply itself said taken out (`said`, the words of the reply the turn is
 * compared with): the text unchanged when there is none.
 */
function withoutSaidStops(text: string, said: readonly string[]): string {
  if (!hasStopWord(text)) return text;
  const words = wordsOf(text);
  const kept: string[] = [];
  let dropped = false;
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] ?? '';
    const next = words[at + 1];
    const phrase = next !== undefined && !hasStopWord(word) && !hasStopWord(next) && hasStopWord(`${word} ${next}`);
    if (phrase && said.some((each, index) => each === word && said[index + 1] === next)) {
      dropped = true;
      at += 1;
    } else if (hasStopWord(word) && said.includes(word)) dropped = true;
    else kept.push(word);
  }
  return dropped ? kept.join(' ') : text;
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
      if (newest !== undefined) newest.words = [...newest.words, ...wordsOf(text)].slice(-ECHO_WORDS_KEPT);
    },
    /** The unit the machine placed `turn`'s speech at, if it has. */
    onsetOf: (turn: number): number | undefined => onsets.get(turn),
    /** The words of the reply being read when `turn`'s speech began (the newest, when the machine has not placed it). */
    of(turn: number): readonly string[] {
      const onset = onsets.get(turn);
      const reply = onset === undefined ? replies.at(-1) : replies.findLast(each => each.from <= onset);
      return reply?.words ?? [];
    },
  };
}
