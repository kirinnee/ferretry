/**
 * `SpeakerPort` OVER THE BROWSER'S `speechSynthesis` — the free voices built into the device.
 *
 * WHAT THIS ADAPTER KNOWS THAT THE REST DOES NOT
 *
 *   - Chrome stops a long utterance after about fifteen seconds, so a caption is spoken as a run of short
 *     utterances (`chunkForSpeech`), one at a time, each started when the last one ends.
 *   - iOS lets speech start only from a tap. `unlock()` is called inside one and speaks a silent,
 *     zero-volume space once; after that, speech started later (the Live loop's reply) is allowed.
 *   - An utterance cancelled by `cancel()` reports `interrupted` or `canceled`: that is a stop, not a
 *     failure, so it is never reported as one. When it belongs to the live reading (something else on the
 *     page cancelled the shared engine) the reading ends as `stopped`; ours are told apart by the
 *     generation number, already bumped by the time the browser reports them.
 *   - THE VOICE IS ALWAYS NAMED. An utterance with no voice set is spoken by the browser's default, which
 *     can be a remote one (Chrome's "Google …" voices) and would send the reply away unannounced. So the
 *     voice comes from the request (vetted by the caller, who says in words if it is remote) or is chosen
 *     here from the voices that stay on the device — and if there is none, or the list is still empty (the
 *     browser loads voices late), the reading is refused with `failed` instead of guessed at.
 *   - A reading that was replaced or stopped must go quiet at once: every callback checks it still
 *     belongs to the live reading (a generation number) before it does anything.
 *
 * The browser objects arrive as `SpeechSynthesisDeps`, so a test drives every path with a fake and no
 * real audio. Nothing here logs, stores or sends the text it is handed.
 */

import { speechCutOfWords, type TextCut } from '../../../contract/index.ts';
import type { SpeakerEvent, SpeakerPort, SpeakerVoice, SpeakRequest, SpokenWord, StopReason } from './ports.ts';
import { LIVE_VOICE_SETTINGS_KEY, parseLiveVoiceSettings } from './live-settings.ts';
import { chunkForSpeech } from './speech-chunks.ts';
import { chooseVoice, clampSpeechRate } from './voice-choice.ts';
import { type SilentVoice, silentVoice } from './silent-voice.ts';
import { estimateCharEnd, wordEndAt } from './word-clock.ts';

/** The slice of `SpeechSynthesisUtterance` this adapter sets and listens to. */
export interface UtteranceLike {
  text: string;
  rate: number;
  volume: number;
  lang: string;
  voice: unknown;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { readonly error?: string }) => void) | null;
  /** Where the engine is in the text, when it says (word by word on desktop Chrome and Safari; some engines never fire it). */
  onboundary?: ((event: { readonly charIndex: number; readonly name?: string }) => void) | null;
}

export interface BrowserVoiceLike {
  readonly voiceURI: string;
  readonly name: string;
  readonly lang: string;
  readonly localService: boolean;
  readonly default: boolean;
}

/** The slice of `SpeechSynthesis` this adapter calls. */
export interface SynthLike {
  speak(utterance: UtteranceLike): void;
  cancel(): void;
  getVoices(): readonly BrowserVoiceLike[];
}

export interface SpeechSynthesisDeps {
  /** Null where the browser has no speech synthesis. */
  readonly synth: SynthLike | null;
  readonly createUtterance: (text: string) => UtteranceLike;
  /** Runs `tick` every `ms` until the returned function is called (the estimate of a voice that fires no word boundary). A suite supplies its own. */
  readonly every?: (tick: () => void, ms: number) => () => void;
  /** Milliseconds now, for the same estimate. */
  readonly now?: () => number;
  /** Where a reading waits that this device did not begin (`silent-voice.ts`). Absent: nobody offers the button, and none waits. */
  readonly silent?: SilentVoice;
}

/** How often the estimate of where a voice with no word boundary has got to is renewed. */
const ESTIMATE_EVERY_MS = 120;

const setIntervalClock = (tick: () => void, ms: number): (() => void) => {
  const timer = setInterval(tick, ms);
  return () => clearInterval(timer);
};

/** How long a reading may take to begin before it is taken for one that needs a tap. A slow engine begins later: the button goes when it does. */
const SILENT_AFTER_MS = 3_000;

const CANCELLED = new Set(['interrupted', 'canceled', 'cancelled']);

const asVoice = (voice: BrowserVoiceLike): SpeakerVoice => ({
  id: voice.voiceURI,
  name: voice.name,
  lang: voice.lang,
  local: voice.localService,
  isDefault: voice.default,
});

/**
 * The browser voice to speak `request` with, or null when none may be used: the voice the caller named if
 * it is still there; else the best voice that stays on the device for the request's language.
 */
const voiceFor = (synth: SynthLike, request: SpeakRequest): BrowserVoiceLike | null => {
  let all: readonly BrowserVoiceLike[];
  try {
    all = synth.getVoices();
  } catch {
    return null;
  }
  const wanted = request.voice ?? null;
  const named = wanted === null ? undefined : all.find(candidate => candidate.voiceURI === wanted.id);
  if (named !== undefined) return named;
  const chosen = chooseVoice(all.map(asVoice), request.language ?? 'en-US');
  if (chosen === null) return null;
  return all.find(candidate => candidate.voiceURI === chosen.id) ?? null;
};

interface Piece {
  readonly segment: number;
  readonly text: string;
  /** Where the piece starts in its caption's text (white space folded to one space, as `chunkForSpeech` reads it). */
  readonly offset: number;
}

/** How far one reading got: the pieces whose `onend` fired, and, inside the next one, where the engine said it was (if it did). */
interface Progress {
  readonly texts: readonly string[];
  ended: number;
  /** Whether piece `ended` has started. */
  started: boolean;
  /** The start of the word the engine last said it was on, in piece `ended`; undefined when it says nothing. */
  charIndex: number | undefined;
}

const wordsOf = (text: string): string[] => text.split(/\s+/u).filter(word => word.length > 0);

/**
 * The words said and not said when a reading is cut: every piece before `ended` whole; the piece being said up to the word the
 * engine last reached (an engine that reports no word position gives SENTENCE-EXACT: the piece in progress counts as not heard,
 * so the ferret says it again); everything after, not heard. The word the engine was on is not counted as heard.
 */
function spokenCut(progress: Progress): TextCut | undefined {
  const heard: string[] = [];
  const notHeard: string[] = [];
  progress.texts.forEach((text, at) => {
    if (at < progress.ended) heard.push(...wordsOf(text));
    else if (at === progress.ended && progress.started && progress.charIndex !== undefined) {
      const head = text.slice(0, progress.charIndex);
      // An engine that points inside a word means the word before it was not finished.
      const said =
        /\s/u.test(text.charAt(progress.charIndex - 1)) || /\s/u.test(text.charAt(progress.charIndex))
          ? head
          : head.replace(/\S+$/u, '');
      heard.push(...wordsOf(said));
      notHeard.push(...wordsOf(text.slice(said.length)));
    } else notHeard.push(...wordsOf(text));
  });
  return speechCutOfWords(heard, notHeard);
}

/** The device's own voice: a speaker that also says where it was when the person stopped it ({@link SpeakerPort.onCut}). */
export type PhoneSpeaker = SpeakerPort & {
  readonly onCut: NonNullable<SpeakerPort['onCut']>;
  readonly onWord: NonNullable<SpeakerPort['onWord']>;
};

export function createSpeechSynthesisSpeaker(deps: SpeechSynthesisDeps): PhoneSpeaker {
  const { synth } = deps;
  let generation = 0;
  let listener: ((event: SpeakerEvent) => void) | null = null;
  let unlocked = false;
  /** The live reading's progress; null when none. */
  let progress: Progress | null = null;
  const cutListeners = new Set<(cut: TextCut) => void>();
  const wordListeners = new Set<(word: SpokenWord) => void>();
  const every = deps.every ?? setIntervalClock;
  const now = deps.now ?? Date.now;
  /** Stops the estimate of the piece being said (none when no piece is). */
  let stopEstimate: (() => void) | null = null;
  const endEstimate = (): void => {
    stopEstimate?.();
    stopEstimate = null;
    deps.silent?.speaks(deps, false);
  };
  /** Stops waiting for the piece handed over to begin, and takes its button away. */
  let stopWatch: (() => void) | null = null;
  const endWatch = (): void => {
    stopWatch?.();
    stopWatch = null;
  };
  const tellWord = (word: SpokenWord): void => {
    for (const heard of [...wordListeners]) heard(word);
  };

  const stopListener = (): void => {
    const heard = listener;
    listener = null;
    progress = null;
    generation += 1;
    endEstimate();
    endWatch();
    deps.silent?.ends(deps);
    heard?.({ type: 'stopped' });
  };

  return {
    supported: synth !== null,
    onCut: heard => {
      cutListeners.add(heard);
      return () => {
        cutListeners.delete(heard);
      };
    },
    onWord: heard => {
      wordListeners.add(heard);
      return () => {
        wordListeners.delete(heard);
      };
    },
    voices: () => (synth === null ? [] : synth.getVoices().map(asVoice)),
    unlock: refused => {
      if (synth === null || unlocked) return;
      unlocked = true;
      try {
        const silent = deps.createUtterance(' ');
        silent.volume = 0;
        synth.speak(silent);
      } catch {
        unlocked = false;
        refused?.();
      }
    },
    speak: (request: SpeakRequest, onEvent) => {
      if (synth === null) {
        onEvent({ type: 'error', reason: 'unavailable' });
        return;
      }
      // The page has ONE `speechSynthesis` and several speakers over it (the live lines, the end-of-turn reading, the ack): only a
      // reading of OUR OWN is replaced, and so cancelled. With none going, a cancel would cut another speaker's line, so this one
      // waits its turn in the engine's own queue.
      if (listener !== null) {
        stopListener();
        try {
          synth.cancel();
        } catch {
          // Nothing was speaking that could be cancelled.
        }
      }
      generation += 1;
      const mine = generation;
      listener = onEvent;
      const tell = (event: SpeakerEvent): void => {
        if (mine !== generation || listener === null) return;
        const heard = listener;
        if (event.type !== 'segment') {
          listener = null;
          progress = null;
          generation += 1;
          endEstimate();
          endWatch();
          deps.silent?.ends(deps);
        }
        heard(event);
      };

      const pieces: Piece[] = request.segments.flatMap((text, segment) => {
        let offset = 0;
        return chunkForSpeech(text).map(piece => {
          const at = offset;
          offset += piece.length + 1;
          return { segment, text: piece, offset: at };
        });
      });
      if (pieces.length === 0) {
        tell({ type: 'end' });
        return;
      }
      const voice = voiceFor(synth, request);
      if (voice === null) {
        tell({ type: 'error', reason: 'failed' });
        return;
      }
      const rate = clampSpeechRate(request.rate);
      const reading: Progress = {
        texts: pieces.map(piece => piece.text),
        ended: 0,
        started: false,
        charIndex: undefined,
      };
      progress = reading;
      let announced = -1;
      const announce = (segment: number): void => {
        if (segment <= announced) return;
        announced = segment;
        tell({ type: 'segment', index: segment });
      };

      /** Bumped by every piece handed over: a piece said again in a tap hears nothing more of its first try. */
      let tries = 0;
      const offer = (at: number): void => {
        const { silent } = deps;
        if (silent === undefined) return;
        const again = (): void => {
          if (mine !== generation) return;
          tries += 1;
          try {
            synth.cancel();
          } catch {
            // Nothing of it was going.
          }
          say(at);
        };
        endWatch();
        silent.set(again);
        stopWatch = () => {
          if (silent.get() === again) silent.set(null);
        };
      };

      const say = (at: number): void => {
        if (mine !== generation) return;
        const piece = pieces[at];
        if (piece === undefined) {
          tell({ type: 'end' });
          return;
        }
        let utterance: UtteranceLike;
        tries += 1;
        const mineToo = tries;
        try {
          utterance = deps.createUtterance(piece.text);
          utterance.rate = rate;
          utterance.voice = voice;
          utterance.lang = voice.lang;
          // The words said so far: the engine's own boundary when it fires one, else an estimate from the piece's start.
          let boundaryHeard = false;
          const wordAt = (charEnd: number): void => {
            if (mine === generation) tellWord({ segment: piece.segment, charEnd: piece.offset + charEnd });
          };
          utterance.onstart = () => {
            if (mineToo !== tries) return;
            if (mine === generation) {
              endWatch();
              reading.ended = at;
              reading.started = true;
              reading.charIndex = undefined;
              endEstimate();
              deps.silent?.speaks(deps, true);
              const began = now();
              wordAt(wordEndAt(piece.text, 0));
              stopEstimate = every(() => {
                if (!boundaryHeard) wordAt(estimateCharEnd(piece.text, now() - began, rate));
              }, ESTIMATE_EVERY_MS);
            }
            announce(piece.segment);
          };
          utterance.onboundary = event => {
            if (mine === generation && reading.ended === at && (event.name === undefined || event.name === 'word')) {
              reading.charIndex = event.charIndex;
              boundaryHeard = true;
              deps.silent?.speaks(deps, true); // an engine that never says it began says at least this
              wordAt(wordEndAt(piece.text, event.charIndex));
            }
          };
          utterance.onend = () => {
            if (mineToo !== tries) return;
            if (mine === generation) {
              endWatch();
              // An engine that said nothing until now was heard all the same: the next piece goes on with it.
              if (!reading.started) deps.silent?.speaks(deps, true);
              reading.ended = at + 1;
              reading.started = false;
              reading.charIndex = undefined;
              endEstimate();
              wordAt(piece.text.length);
            }
            announce(piece.segment);
            say(at + 1);
          };
          utterance.onerror = event => {
            if (mineToo !== tries) return;
            if (event.error === 'not-allowed' && deps.silent?.watched() === true) return offer(at);
            // A cancellation of a stale reading never gets here (`tell` ignores it); one of the live reading
            // means the shared engine was cancelled from outside, so the reading is over.
            tell(
              event.error !== undefined && CANCELLED.has(event.error)
                ? { type: 'stopped' }
                : { type: 'error', reason: 'failed' },
            );
          };
          deps.silent?.handed(deps);
          synth.speak(utterance);
          endWatch();
          if (deps.silent?.watched() === true) {
            // Behind another reading of this page it waits its turn, not for a tap: looked at again as long after.
            stopWatch = every(() => {
              if (deps.silent?.busy() !== true) offer(at);
            }, SILENT_AFTER_MS);
          }
        } catch {
          tell({ type: 'error', reason: 'failed' });
        }
      };
      say(0);
    },
    stop: (reason?: StopReason) => {
      if (synth === null || listener === null) return;
      // Only the person's own stop is a cut-off (anything else was no one's choice: nothing is told); where it fell is read BEFORE the reading is forgotten.
      const cut = reason === 'person' && progress !== null ? spokenCut(progress) : undefined;
      stopListener();
      try {
        synth.cancel();
      } catch {
        // Already quiet.
      }
      if (cut !== undefined) for (const heard of [...cutListeners]) heard(cut);
    },
  };
}

/** The speaker for this browser: the real `speechSynthesis`, or an unsupported one where there is none. */
export function browserSpeaker(): SpeakerPort {
  const present = typeof globalThis.speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined';
  const synth = present ? (globalThis.speechSynthesis as unknown as SynthLike) : null;
  try {
    // Browsers load their voice list on the first ask; asking now means it is there by the time of a tap.
    synth?.getVoices();
  } catch {
    // No list yet; a reading will say so.
  }
  return createSpeechSynthesisSpeaker({
    synth,
    createUtterance: text => new SpeechSynthesisUtterance(text) as unknown as UtteranceLike,
    silent: silentVoice,
  });
}

/** The page's one speaker that a tap let in, and the browser's voice it is for; kept only where there is a voice to let in. */
let tapped: { readonly synth: unknown; readonly speaker: SpeakerPort } | undefined;

/** Whether the person chose this device's own voice for the replies, read from its own record (one that cannot be read: not chosen). */
function deviceReads(): boolean {
  try {
    return parseLiveVoiceSettings(globalThis.localStorage.getItem(LIVE_VOICE_SETTINGS_KEY)).replyOnPhone;
  } catch {
    return false;
  }
}

/**
 * Lets this device's own voice begin LATER, by itself: called inside the tap that starts a call, because iOS lets speech start only
 * from one (`unlock`), and the reply comes long after it. The browser remembers it for the page, whichever speaker says the reply.
 *
 * ONLY WHERE THIS DEVICE WAS CHOSEN TO READ. Safari has an open report that speech cuts other sound of the page off
 * (https://bugs.webkit.org/show_bug.cgi?id=218815), and the computer's voice is such a sound, made in the same tap: a silent word for
 * everybody could take the reply from the many who hear the computer.
 */
export function unlockDeviceVoice(refused?: () => void): void {
  if (!deviceReads()) return;
  const synth = globalThis.speechSynthesis;
  if (tapped === undefined || tapped.synth !== synth) {
    const speaker = browserSpeaker();
    if (!speaker.supported) return;
    tapped = { synth, speaker };
  }
  tapped.speaker.unlock(refused);
}
