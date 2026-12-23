import type { LinkClass, SampleCut } from '../../../contract/index.ts';

/**
 * One 40 ms unit of the microphone: the 640 samples (barge-in listens to them) and the one constant-size Opus packet they were
 * encoded to, in the microphone's own code, where the audio is captured.
 */
export interface MicUnit {
  readonly samples: Int16Array;
  readonly packet: Uint8Array;
  /** Only while the microphone is LOCAL ONLY: what it really heard. `samples` and `packet` are then silence, and this never leaves the page. */
  readonly local?: Int16Array;
  /** Made of silence by Mute (or of the first moment after an Unmute, 150 ms or more): it holds nothing the person said. */
  readonly silent?: true;
  /** The page's reply was heard when this unit was CAPTURED (before any encoding), by the {@link MicSource.markHeard} probe. */
  readonly heard?: boolean;
  /** A kept unit `release` sends now, on top of real time: the machine does not count it against its real-time budget. */
  readonly preRoll?: boolean;
  /** Where the page's reply was in its sound when this unit was CAPTURED, by the {@link MicSource.markPlace} probe; never read again after the encode. */
  readonly place?: SampleCut;
  /** Echo RMS expected left in `samples` (voice mode's canceller, never `Infinity`); 0 with no reply playing or no canceller. */
  readonly echo?: number;
  /** The same unit BEFORE the canceller, only where the canceller changed it (never sent): barge-in's no-canceller baseline. */
  readonly raw?: Int16Array;
}

/**
 * Whether the microphone is paused (V-11): the capture went quiet (the system took it, the page was hidden and stopped delivering samples)
 * while the stream stays open. `failure` is why a reopen did not work, in a sentence for the person.
 */
export type MicState = { readonly paused: false } | { readonly paused: true; readonly failure?: string };

/**
 * WHETHER THE PERSON CAN BE HEARD on this stream, told from the units that LEFT the page, never from the machine's state (the machine is
 * ready before the microphone is, and nothing said in between is kept):
 *  - `starting`: no unit has left yet (permission, the sound route, the encoder);
 *  - `muted`: the newest unit was silence made by Mute; it stays so after Unmute until real sound leaves;
 *  - `open`: real sound leaves the page (under the phone's own voice the page itself hears it, which counts).
 */
export type MicHearing = 'starting' | 'muted' | 'open';

/** The microphone as 640-sample units, one every 40 ms for as long as it is open, each already encoded. */
export interface MicSource {
  /**
   * Waits for the person's answer where the browser still has to ask for permission (at once where it does not). The connection opens
   * after it: a machine ends a connection with no sound for 5 s, and a question can stay open longer. Nothing is heard yet: `start`
   * uses the capture that was granted, so the browser asks once. Rejects if it is refused.
   */
  ask?(): Promise<void>;
  /**
   * Opens the microphone; each call of `onUnit` is exactly one 40 ms unit, in order. Rejects if it is refused. `linkClass` is the
   * class the stream named, which sets the packet size. `onFailed` is told once if the encoder fails after the start.
   * `onState` is told each time the microphone pauses or comes back; the panel then mutes the stream, so a paused microphone sends exactly what Mute sends.
   */
  start(
    onUnit: (unit: MicUnit) => void,
    linkClass: LinkClass,
    onFailed: (cause: unknown) => void,
    onState?: (state: MicState) => void,
  ): Promise<void>;
  /** Opens the capture again after a pause (the person's Resume, or the page coming back). Never rejects: a failure is told to `onState`. */
  resume?(): Promise<void>;
  /**
   * Told at each mute edge: from then on the microphone makes silence where it captures (before any buffering or encoding), and a
   * unit that was captured before a Mute and is still being encoded is replaced by silence. An Unmute lets out only what is captured after it
   * (and not its first 150 ms). The stream sends what it is given.
   */
  setMuted(muted: boolean): void;
  /** The question asked AT CAPTURE of each block: is the reply heard now? Its answer rides the units as `heard` (none: never marked). */
  markHeard?(heardNow: () => boolean): void;
  /** The question asked AT CAPTURE of each block: where is the reply's sound now? Its answer rides the units as `place` (none: never stamped). */
  markPlace?(placeNow: () => SampleCut | undefined): void;
  /**
   * LOCAL ONLY (V3, under the phone's own voice): units still come every 40 ms with the real sound in `local`, but what is sent is
   * silence, and the last 600 ms of real units are kept. Leaving it without `release` drops what was kept.
   */
  setLocalOnly?(on: boolean): void;
  /** Ends local-only and sends the kept real units in order, then live audio (barge-in fired). Nothing is sent unless it is called. */
  release?(): void;
  stop(): void;
}
