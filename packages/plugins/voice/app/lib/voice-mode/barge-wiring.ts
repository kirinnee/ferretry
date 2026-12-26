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
 * nor interrupt the ferret's work, and the machine does not send them. A turn that holds a STOP WORD (review 3423 fix 4: "no"
 * heard while the reply says "no") is the reply's own only by ONE text rule against the moment it was heard: every word of it but
 * a hesitation ("um") is, in order, among the words the reply was AUDIBLY saying from {@link RECENT_MS} (and the playback delay the
 * player's clock does not hold, {@link UNKNOWN_LATE_MS}) before the turn's start to its end (the word clock's audible place,
 * `word-clock.ts`, stamped as each microphone unit was captured; the start is where the machine placed the turn, the end the last
 * unit the person's sound was loud in), and a stop PHRASE ("hold on") is there only as the reply said it, word for word next to
 * each other. Then it decides nothing. Anything else counts
 * as any words do (a stop word stops the reply; two real words stop it and three interrupt the work, unchanged), so a person's
 * "Stop." is never lost to a story that said "stop" seconds before, and "Hold on." over a reply saying "carry on" is the person.
 * No word's time is guessed, and no single word is matched on its own: the whole turn is, or nothing is. A pause they started
 * is given back by the confirm machine's own timer, so an echo costs a moment of the reply, never the reply.
 *
 * TIME is counted in the 40 ms microphone units it is fed (they arrive in real time), so a paused or muted microphone never
 * makes a pause run out by itself; the panel releases a pause when the microphone goes away.
 */
import type { SampleCut, StreamSnapshot } from '../../../contract/index.ts';
import {
  ECHO_TAIL_MS,
  ECHO_WORDS_KEPT,
  FILLERS,
  UNIT_MS,
  hasStopWord,
  isEchoOf,
  wordsOf,
} from '../../../contract/index.ts';
import { createBargeInDetector, createSpeechCount } from './barge-in.ts';
import { type BargeAction, createBargeConfirm } from './barge-confirm.ts';
import { createSpeakerBarge } from './barge-speaker.ts';
import { createSpeechWins } from './speech-wins.ts';
import { createWorkGate } from './work-gate.ts';
import { turnInFlight } from './turn-loss.ts';
import { createWordClock, type SoundingWords } from './word-clock.ts';
import type { LineWordsEvent } from '../stream/voice-stream.ts';

/**
 * How long before a turn's start the reply's audible words still count as what the turn may be hearing back (ms). An echo's
 * start lands INSIDE the word it is hearing: the trail stamps each microphone unit with where the person's ears were in the reply
 * when it was captured, and the rig's loop (a person alone) puts the first loud unit 96-120 ms after the sound. So the window
 * needs only that loop's slack before the start. It must stay short: in the rig's `sw-wait` cell (three runs, two browsers) the
 * person's "Wait." starts 0.22-0.35 s after the reply's own "wait," hands over to its next word, and 1.5 s (or anything over
 * about 0.25 s) took the person's word for the reply's. What this leaves out: a word recognition takes from the machine's
 * 0.3 s lead-in before the start it placed (`LEAD_IN`, `session.ts`) is not in the window, so an echo whose first word was
 * only in that lead-in counts as the person (it stops the reply; the rig sends no echo turn in any cell).
 */
const RECENT_MS = 200;
/**
 * How much later than the real audible place a unit's `place` may be when nothing says (ms): the output delay the player's clock
 * (`currentTime - outputLatency`) does not hold, while the page's echo canceller has measured no delay: whether or not the browser
 * reports a latency, since a reported one says nothing of the element's own buffering (review 3454 r4: 150 ms reported, 250 ms
 * buffered). It is the delay the canceller is built to find (its search reaches 0-500 ms, `echo-canceller.ts`), so the window
 * reaches as far back as any echo the page expects can lie: a Bluetooth A2DP speaker adds about 100-300 ms and the review's
 * replay 300 ms unreported plus a 96 ms capture loop. The cost: a person's own stop word said within this of the reply saying the SAME stop word is taken for the reply's
 * (as base did for any such word); a re-said one, during the pause their voice made, counts.
 */
export const UNKNOWN_LATE_MS = 500;
/** How long the reply's audible words are kept (ms): a turn's words arrive up to a few seconds after it began. */
const TRAIL_MS = 12_000;

export interface BargeEffects {
  readonly pause: () => void;
  readonly resume: () => void;
  /** The reply is stopped; `turn`: the spoken turn whose words stopped it (none when sound alone did). */
  readonly stop: (turn?: number) => void;
  /**
   * The reply is over for good because a turn was SENT over it (its message is already with the ferret): a plain hush of every voice, with no cut
   * and no note to the ferret, and nothing that falls on the new turn's answer.
   */
  readonly retire: () => unknown;
  readonly interruptWork: (turn: number) => void;
  /**
   * A turn's FINAL words, said over a playing reply, decided nothing, and why (a code, never a word): the reply's own words heard
   * back (`echo`, `reply_stop_word`) or the confirm machine's reason (`BargeDecline`). The panel logs it on the page.
   */
  readonly notActed?: (turn: number, why: string) => void;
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
   * `late`: how much later than the real audible place `place` may be (ms): the output delay the player's clock does not hold,
   * as the page's echo canceller has MEASURED it (`playback-late.ts`). Left out (nothing measured yet, a reported latency or
   * not), it is not known: {@link UNKNOWN_LATE_MS}.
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
    late?: number,
  ): void;
  /**
   * The machine's latest snapshot: which turn is open (speech-wins), and in which microphone unit its speech began (whose
   * words count as talking over the reply, `barge-confirm.ts`), and the speaker lock's verdict on it (`barge-speaker.ts`).
   */
  snapshot(
    snapshot: Pick<StreamSnapshot, 'state' | 'turn' | 'began' | 'speaker'> & Partial<Pick<StreamSnapshot, 'last'>>,
  ): void;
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
  /** A whole revision of the open turn's words (`final`: the machine's last word on the turn, the one a reason is logged for). */
  words(words: { readonly turn: number; readonly text: string; readonly final?: boolean }): void;
  /** Gives a pause back (the stream or the microphone went away). */
  release(): void;
}

export function createBargeWiring(effects: BargeEffects): BargeWiring {
  const notActed = effects.notActed ?? (() => undefined);
  /** The cleaned sound: only its judgement of each unit (loud or not) is used. */
  const detector = createBargeInDetector();
  /** The detector with no canceller: the raw microphone, no echo claimed, never reset from outside. */
  const baseline = createBargeInDetector();
  /** Speech counted on units both judge loud; reset whenever the baseline fires, so it never runs ahead of it. */
  const count = createSpeechCount();
  const confirm = createBargeConfirm();
  /** Speaker lock (`barge-speaker.ts`): while locked, whose words may stop the reply. Silent in every other lock state. */
  const speaker = createSpeakerBarge();
  /** The words the replies said, per reply (newest last): the one being read and, until it ends, the one cut before it. */
  const replies = createHeardReplies();
  const work = createWorkGate(effects.interruptWork);
  const wins = createSpeechWins(turn => {
    work.interrupt(turn);
    // The turn is being stopped: whatever it still had to say is dropped with it.
    replies.cut();
    effects.stop(turn);
  });
  /** How many microphone units have been fed: the next one's number on the count the machine's `began` is in. */
  let units = 0;
  /** The word clock of the lines the machine speaks, and the word it was saying at each unit its sound was heard, oldest first. */
  const clock = createWordClock();
  const trail: { readonly unit: number; readonly said: SoundingWords }[] = [];
  /** The units the person's sound was loud in (after the canceller: what the machine hears), oldest first: where a turn ends. */
  const louds: number[] = [];
  let openTurn = 0;
  let working = false;
  /** The playback delay the clock does not hold, as of the newest unit (ms). */
  let lateMs = UNKNOWN_LATE_MS;
  const act = (action: BargeAction | undefined, turn?: number): void => {
    if (action === 'retire') {
      // The page says whether there was an OLD answer to end: with the sent turn's own row already on the page, what is being said is the
      // new answer, nothing is ended, and the reply may still be talked over.
      if (effects.retire() === false) confirm.rearm();
      else replies.cut();
      return;
    }
    if (action === 'stop') replies.cut();
    if (action === 'stop') effects.stop(turn);
    else if (action !== undefined) effects[action]();
  };
  /** Words that may count (not the reply's echo, and, while the lock is on, the person's or too short to tell apart): decide. */
  const deliver = (turn: number, text: string): void => {
    act(confirm.words(turn, text), turn);
    // Not another voice's turn, and not a bare stop word while locked (its WORK stop is the machine's judge): speech wins for the rest.
    if (!speaker.everOther(turn) && !speaker.ownsWorkStop(text)) wins.words(turn, text);
  };
  return {
    unit(samples, armed, isWorking, sounding = armed, echo = 0, raw, place, late) {
      const unit = units;
      lateMs = late ?? UNKNOWN_LATE_MS;
      units += 1;
      const now = units * UNIT_MS;
      working = isWorking;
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
      // A turn already judged another voice makes no pause (a pause that was made for it is given back at once, `snapshot`).
      const fired = baseFired && (passed || counted) && !speaker.holdsPause;
      act(confirm.unit({ now, unit, armed, sounding, fired, loud }));
    },
    snapshot({ state, turn, began, speaker: lock, last }) {
      openTurn = state === 'hearing' ? turn : turn + 1;
      if (began !== undefined) {
        confirm.began(turn, began);
        replies.began(turn, began);
      }
      // The machine's turn: while one is open over the reply a pause holds; a SENT turn stops the old answer for good (also a one-word
      // turn); one the machine dropped gives the pause back.
      const ended = confirm.turn({ open: turnInFlight({ turn, last }) ? turn : undefined, last });
      if (ended !== undefined) act(ended.action, ended.turn);
      // Speaker lock: a turn judged another voice gives a paused reply back at once; one judged the person's lets its waiting words count.
      work.snapshot(lock);
      const effect = speaker.snapshot({ state, turn, speaker: lock });
      if (effect.resume) act(confirm.release());
      for (const held of effect.release) deliver(held.turn, held.text);
    },
    replyStarted: () => replies.startReply(units),
    spoken(text, timed) {
      replies.spoken(text, units);
      if (timed !== undefined) clock.add(timed);
    },
    words({ turn, text, final = false }) {
      wins.observe({ working, openTurn });
      const skip = (why: string): void => {
        if (final) notActed(turn, why);
      };
      if (hasStopWord(text)) {
        // A stop word never reaches the reply's own echo filter (`isEchoOf`): it is the reply's only if the WHOLE turn is what the
        // reply was audibly saying while it was heard. With no onset placed, nothing places it: it counts.
        const began = replies.onsetOf(turn);
        if (
          began !== undefined &&
          isHeardBack(text, recentWords(trail, began - lateMs / UNIT_MS, turnEnd(louds, began, units)))
        )
          return skip('reply_stop_word');
      } else if (isEchoOf(text, replies.of(turn))) return skip('echo');
      const gate = speaker.words(turn, text);
      if (gate === 'drop') return skip('other_speaker');
      // 'wait': held until the lock's verdict comes (`unit` releases it through `deliver`).
      if (gate === 'wait') return;
      const declined = confirm.declined(turn, text);
      // Words with no reply playing are an ordinary turn, never a lost stop: only one over a reply says why it decided nothing.
      if (declined !== undefined && declined !== 'no_reply') skip(declined);
      deliver(turn, text);
    },
    release: () => act(confirm.release()),
  };
}

/**
 * The last unit of the turn that began at `began`: the last its sound was loud in (on the page's own capture count, never an
 * estimate). A turn the page never heard loud (a soft voice, or an echo the canceller quietened) ends now.
 */
function turnEnd(louds: readonly number[], began: number, now: number): number {
  const last = louds.at(-1);
  return last !== undefined && last >= began ? last : now;
}

/** One word the reply was audibly saying, and where it is in the reply's own word order (`SoundingWords.first`). */
interface RecentWord {
  readonly word: string;
  readonly order: number;
}

/**
 * The words the reply was AUDIBLY saying from {@link RECENT_MS} before unit `began` (already moved back by the playback delay the
 * clock does not hold) to unit `end`, in order, each word of the reply once (the trail holds it at every unit it sounded in).
 */
function recentWords(
  trail: readonly { readonly unit: number; readonly said: SoundingWords }[],
  began: number,
  end: number,
): readonly RecentWord[] {
  const from = began - RECENT_MS / UNIT_MS;
  const words: RecentWord[] = [];
  let last: string | undefined;
  for (const { unit, said } of trail) {
    if (unit < from || unit > end || said.key === last) continue;
    last = said.key;
    words.push(...said.words.map((word, k) => ({ word, order: said.first + k })));
  }
  return words;
}

/**
 * Whether every word of `text` but a hesitation is, in order, in `recent`: the whole turn is the reply heard back. A stop PHRASE
 * ("hold on", "shut up") counts only where the reply said it as one, its words next to each other IN THE REPLY (the word clock's
 * own order, as base matched it), never merely next to each other among the moments sampled: "Hold on" over "I can hold it on the
 * edge" is the person, even where a 128 ms capture block stepped over the 80 ms "it" (review 3454 r4).
 */
function isHeardBack(text: string, recent: readonly RecentWord[]): boolean {
  const heard = wordsOf(text).filter(word => !FILLERS.has(word));
  let from = 0;
  for (let at = 0; at < heard.length; ) {
    const [first = '', second] = isStopPhraseAt(heard, at) ? heard.slice(at, at + 2) : [heard[at]];
    const found = findHeard(recent, from, first, second);
    if (found === undefined) return false;
    from = found + 1;
    at += second === undefined ? 1 : 2;
  }
  return heard.length > 0;
}

/**
 * Where in `recent`, from `from` on, the reply said `first` (and, for a phrase, `second` as its very next word): the index of the
 * phrase's last word, or `undefined`.
 */
function findHeard(recent: readonly RecentWord[], from: number, first: string, second?: string): number | undefined {
  for (let found = from; found < recent.length; found += 1) {
    const one = recent[found];
    if (one?.word !== first) continue;
    if (second === undefined) return found;
    const next = recent.findIndex(
      (each, index) => index > found && each.word === second && each.order === one.order + 1,
    );
    if (next >= 0) return next;
  }
  return undefined;
}

/** Two words that stop the reply together and neither alone ("hold on", "shut up"). */
function isStopPhraseAt(words: readonly string[], at: number): boolean {
  const word = words[at] ?? '';
  const next = words[at + 1];
  return next !== undefined && !hasStopWord(word) && !hasStopWord(next) && hasStopWord(`${word} ${next}`);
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
