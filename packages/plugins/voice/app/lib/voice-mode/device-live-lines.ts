/**
 * SPEAKING WHILE THE FERRET WORKS, IN THIS PHONE'S OWN VOICE (voice mode V1). The same job as `live-lines.ts`, for a person who
 * chose "Phone's own voice" as the reply voice: a `<voice>` line the ferret finishes mid-turn is spoken by the device's
 * `speechSynthesis` at once, behind the line being said now, and never waits for the turn to end. The end-of-turn reading says
 * only what was not played (the reader of the rows owns that; this file tells it what became of each line).
 *
 * THE QUEUE POLICY is the machine voice's, word for word, and shared: the first line of a turn, a line the reader did not call
 * progress, a line being said and the newest line are never dropped; a waiting line KNOWN to be progress with a newer line behind
 * it is dropped (`staleProgress`).
 *
 * ONE LINE AT A TIME. The browser's voice has no queue the page can take a line back from, so a line is handed to it only when
 * the one before it has ended; a waiting line is therefore still ours to drop. The line handed over counts as started: a drop
 * would cut it off mid-word.
 *
 * WHAT BECAME OF EACH LINE is told to whoever handed it over (`ended`), with the same words as the machine's voice: `played`,
 * `dropped`, `hushed` (the tab went to the background: said, heard or not, never read again), `failed` (the device could not say it:
 * the end-of-turn reading may try) and `unplayed` (something else took the voice, the person talked over it, or the panel went
 * away: the end-of-turn reading says it).
 *
 * `active` (told by `onActive`) is true while any line waits or plays: the panel keeps the microphone muted for exactly that long,
 * because this device's voice cannot be told apart from the person's by the machine.
 *
 * Nothing here keeps or logs the words beyond the line waiting.
 */
import { staleProgress, type LineOutcome } from '../../../contract/index.ts';
import type { SpeakerPort, SpeakRequest } from '../voice-chat/ports.ts';
import { chooseLocalVoice, chooseVoice, clampSpeechRate } from '../voice-chat/voice-choice.ts';
import type { LiveLine, LiveSink } from './live-lines.ts';

export interface DeviceLiveLinesDeps {
  /** The device's own voice. Its `supported` says whether a line can be said at all. */
  readonly speaker: Pick<SpeakerPort, 'supported' | 'speak' | 'stop'> & Partial<Pick<SpeakerPort, 'onWord'>>;
  /** Told how far the voice is in the line being said (its text and the end of the last word said), and `null` when no line is: what marks the words said on the page. */
  readonly onMark?: (mark: { readonly text: string; readonly charEnd: number } | null) => void;
  /** The voice, rate and language of a line, read each time one is handed over (the person's settings). */
  readonly options: () => Omit<SpeakRequest, 'segments'>;
  /** Told when the device's voice starts and stops being heard for live lines. */
  readonly onActive?: (active: boolean) => void;
}

export interface DeviceLiveLines extends LiveSink {
  /** The person talked over it: everything waiting and playing is stopped and told as not played. */
  hush(): void;
  /** The panel is going away: the same stop, with no sound left behind. */
  dispose(): void;
}

interface Entry {
  readonly id: string;
  readonly text: string;
  readonly kind: LiveLine['kind'];
  readonly ended: (outcome: LineOutcome) => void;
  /** The reader said the ferret went on working after it. */
  progress: boolean;
  /** Handed to the device's voice: from then on it is never dropped. */
  started: boolean;
}

export function createDeviceLiveLines(deps: DeviceLiveLinesDeps): DeviceLiveLines {
  let entries: Entry[] = [];
  let active = false;
  /** Bumped whenever the queue is stopped from here, so the voice's answer to our own stop is not taken for someone else's. */
  let epoch = 0;
  /** Stops listening to the words of the line being said. */
  let stopWords: (() => void) | null = null;
  const unmark = (): void => {
    if (stopWords === null) return;
    stopWords();
    stopWords = null;
    deps.onMark?.(null);
  };

  const settle = (): void => {
    const now = entries.length > 0;
    if (now === active) return;
    active = now;
    deps.onActive?.(now);
  };

  const finish = (entry: Entry, outcome: LineOutcome): void => {
    if (entries[0] === entry) unmark();
    entries = entries.filter(each => each !== entry);
    entry.ended(outcome);
  };

  /** Hands the oldest line to the voice when it is idle (the head of the queue is the line being said). */
  const pump = (): void => {
    const head = entries[0];
    if (head === undefined || head.started) return;
    head.started = true;
    const mine = epoch;
    const request: SpeakRequest = { ...deps.options(), segments: [head.text] };
    unmark();
    // The voice says its words as it goes, only while it is reading this line (a line it was not asked to say is never marked).
    stopWords =
      deps.speaker.onWord?.(word => {
        if (mine === epoch && entries[0] === head) deps.onMark?.({ text: head.text, charEnd: word.charEnd });
      }) ?? null;
    try {
      deps.speaker.speak(request, event => {
        if (mine !== epoch || entries[0] !== head) return;
        if (event.type === 'segment') return;
        if (event.type === 'end') finish(head, 'played');
        // Another reading took the voice (or the browser cancelled it): this line, and what waits behind it, are not said.
        else if (event.type === 'stopped') return void stopAll('unplayed');
        else finish(head, 'failed');
        settle();
        pump();
      });
    } catch {
      finish(head, 'failed');
      settle();
      pump();
    }
  };

  /** Silences the voice and tells every line it was not (fully) said. */
  const stopAll = (outcome: 'unplayed' | 'hushed' | 'dropped'): void => {
    const left = entries;
    if (left.length === 0) return;
    entries = [];
    epoch += 1;
    unmark();
    try {
      deps.speaker.stop('automatic');
    } catch {
      // Already quiet.
    }
    for (const entry of left) entry.ended(outcome);
    settle();
  };

  return {
    say(line, ended) {
      if (!deps.speaker.supported) return false;
      entries.push({ id: line.id, text: line.text, kind: line.kind, ended, progress: false, started: false });
      prune();
      settle();
      pump();
      return true;
    },
    outdate(ids) {
      const known = new Set(ids);
      for (const entry of entries) if (known.has(entry.id)) entry.progress = true;
      prune();
    },
    quiet: () => stopAll('hushed'),
    // The person talked over it: what was waiting is dropped for good, never finished and never read again.
    hush: () => stopAll('dropped'),
    dispose: () => stopAll('unplayed'),
  };

  /** The lines the newest one outdates are taken back and told as dropped. */
  function prune(): void {
    const stale = new Set(staleProgress(entries));
    if (stale.size === 0) return;
    const gone = entries.filter((_, index) => stale.has(index));
    entries = entries.filter((_, index) => !stale.has(index));
    for (const entry of gone) entry.ended('dropped');
  }
}

/** The voice, rate and language a live line is said with: the person's picks, else the best voice that stays on the device (`localOnly`: always one of those). */
export const deviceLineOptions = (
  speaker: Pick<SpeakerPort, 'voices'>,
  settings: { readonly voiceId: string | null; readonly rate: number },
  language: string,
  localOnly = false,
): Omit<SpeakRequest, 'segments'> => {
  let voice = null;
  try {
    voice = (localOnly ? chooseLocalVoice : chooseVoice)(speaker.voices(), language, settings.voiceId ?? undefined);
  } catch {
    // No list yet: the speaker picks one itself, or refuses.
  }
  return { rate: clampSpeechRate(settings.rate), voice, language };
};
