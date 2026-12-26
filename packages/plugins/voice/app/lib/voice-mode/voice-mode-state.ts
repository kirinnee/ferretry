/**
 * What the voice-mode store holds and offers: the per-ferret state, the notice's offer, the runner's status and the store's
 * interface. The store itself (`voice-mode-store.ts`) is the one implementation; this is the vocabulary it and its readers share.
 */
import type { StreamState } from '../../../contract/index.ts';
import type { ReplyPlayer } from '../stream/voice-stream.ts';
import type { LiveDraft } from './draft.ts';
import type { LiveSink } from './live-lines.ts';

/** What the notice offers when the machine has no speech: its name, the download's size, and whether an install is already going. */
export interface SpeechOffer {
  readonly machine: string;
  readonly sizeBytes: number;
  readonly installing: boolean;
  /** A later Talk or a started call has replaced the press this offer came from: it must not start by itself. */
  readonly stale?: () => boolean;
}

/** What the runner is doing while voice mode is on: what the Talk button shows and says. */
export interface VoiceModeStatus {
  /** What the machine (or this phone's engine) is doing: loading, listening, hearing, working, or muted (the mic sends nothing). */
  readonly state: StreamState;
  /** Whose voice is being heard right now: the machine's, this device's own, or no one's. */
  readonly voice: 'machine' | 'device' | 'none';
  /** The same, in one sentence: the Talk button's tooltip and its screen-reader announcement. */
  readonly sentence: string;
  /** How the last turn that did not go ended, in words (the chat draws its own; the call bar draws this when the chat is off screen). */
  readonly outcome?: { readonly turn: number; readonly sentence: string } | null;
  /** The stream dropped and is being reopened: the call says "Reconnecting", whatever else it says beside it. */
  readonly reconnecting?: boolean;
  /** With `muted`: the system took the microphone, the person did not press Mute. */
  readonly micPaused?: true;
  /** No sound of the microphone has left the page yet: the person is not heard, so nothing says "Listening". */
  readonly micStarting?: true;
  /** The machine said it is late with the open turn (it will be sent once it catches up); the call bar says "Catching up". */
  readonly behind?: true;
}

/** The notice when the call ends while the machine was late with the person's last words (they are not sent). */
export const BEHIND_END_NOTICE = 'Your last words were not sent.';

/** The notice when the call ends while the person's last words were final and being sent at that moment: they may or may not have gone. */
export const MAYBE_END_NOTICE = 'Your last words may not have been sent.';

/** Before the runner has said anything. */
export const STARTING_STATUS: VoiceModeStatus = {
  state: 'loading',
  voice: 'none',
  sentence: 'Starting voice mode…',
  micStarting: true,
};

/** Kept words as the page holds them: the stream that heard them and the turn name them to the machine. */
export interface KeptHeld {
  readonly streamId: string;
  readonly turn: number;
  readonly words: string;
}

export interface VoiceModeState {
  readonly active: boolean;
  /** The machine the voice goes to (named in the panel); empty while off. */
  readonly machine: string;
  /** Why voice mode is not running, when it stopped by itself or could not start. Cleared by Dismiss or the next start. */
  readonly notice: string | null;
  /** With `notice`: the machine has no speech, and the notice carries the button that installs it. */
  readonly offer?: SpeechOffer;
  /** With `notice`: the notice carries a Retry button (the machine could not be reached, or the stream could not be reopened). */
  readonly retry?: true;
  /** With `notice`: the ferret is stopped, and the notice carries a Resume button that brings it back and then starts voice mode. */
  readonly stopped?: true;
  /** The sound output created inside the tap that started voice mode; the panel plays the machine's voice through it. */
  readonly player?: ReplyPlayer;
  /**
   * This voice-mode session's name, minted when it started and kept until it ends: a stream that drops and reopens inside it
   * says the same one, so the machine's entry message is not sent again. Empty while off.
   */
  readonly session: string;
  /**
   * Whether the PERSON pressed Mute. It lives here, not in the runner, so a stream that is reopened under the same session keeps it.
   */
  readonly muted: boolean;
  /** What the runner is doing now. Starts as "loading"; replaced by `setStatus`. */
  readonly status: VoiceModeStatus;
  /**
   * Whether the PERSON pressed "Mute reply voice": the reply text still arrives in the chat, and nothing is spoken (neither the
   * machine's voice nor this device's). Like `muted` it lives here so a reopened stream keeps it; a new voice mode starts
   * with the voice on.
   */
  readonly replyMuted: boolean;
  /** Words the machine kept because this device went silent at a send, offered back with Send and Drop (`kept-words.tsx` fills it). */
  readonly kept?: KeptHeld;
  /** The grey bubbles of what the machine hears while the person talks (`draft.ts`); screen-only, drawn above the composer. Absent when none. */
  readonly drafts?: readonly LiveDraft[];
}

export const OFF: VoiceModeState = {
  active: false,
  machine: '',
  notice: null,
  session: '',
  muted: false,
  status: STARTING_STATUS,
  replyMuted: false,
};

export interface VoiceModeStore {
  get(ferretId: string): VoiceModeState;
  /** Claims the one call for a press that has to wait: true until a later claim or a later start. */
  claim(): () => boolean;
  /** Starts voice mode on the machine. `player` is the sound output made inside the tap. */
  start(ferretId: string, machine: string, player?: ReplyPlayer): void;
  /** The person's Mute / Unmute. Kept across a reopened stream; a new voice mode starts unmuted. */
  setMuted(ferretId: string, muted: boolean): void;
  /** The person's Mute reply voice / Unmute reply voice. Kept across a reopened stream; a new voice mode starts with the voice on. */
  setReplyMuted(ferretId: string, replyMuted: boolean): void;
  /**
   * The microphone's level right now, 0 (silence) to 1, as the runner measures it: what the waveform in the composer draws. It is
   * NOT state (it changes ~20 times a second and re-renders nothing): whoever draws it reads the latest with `level` on its own clock.
   */
  setLevel(ferretId: string, level: number): void;
  level(ferretId: string): number;
  /** The runner says what it is doing; the Talk button shows it. A change only: the same status again re-renders nothing. */
  setStatus(ferretId: string, status: VoiceModeStatus): void;
  /** The kept words on offer (`null`: none, or they were sent or dropped). The same words again re-render nothing. */
  setKept(ferretId: string, kept: KeptHeld | null): void;
  /** The runner says which live drafts to draw now (none: `[]`). The same list again re-renders nothing. */
  setDrafts(ferretId: string, drafts: readonly LiveDraft[]): void;
  /** Ends voice mode for the ferret. `notice` is shown above the composer until it is dismissed. */
  end(ferretId: string, notice?: string, offer?: SpeechOffer, retry?: boolean, stopped?: boolean): void;
  dismiss(ferretId: string): void;
  /** The panel's machine voice for live lines (`null` when it goes). Not part of what is drawn, so it never re-renders anything. */
  attachLive(ferretId: string, sink: LiveSink | null): void;
  /** The machine voice live lines go to, while the panel has one. */
  live(ferretId: string): LiveSink | undefined;
  /** The person cut the voice off (talked over it, typed, or muted it): everything the turn still had to say is dropped, on every listener. */
  cutLive(ferretId: string, kind?: 'retire'): boolean;
  /**
   * Hears {@link cutLive} for this ferret. Returns how to stop. `retire`: a turn the person SENT ended the answer (a plain stop: no cut note), not the
   * person cutting in; the listener answers `false` when there was no OLD answer to end (the sent turn's own row is already on the page), and then
   * `cutLive` answers `false` and nothing is hushed. With no listener, or none that says no, it answers `true`.
   */
  onCut(ferretId: string, listener: (kind?: 'retire') => boolean | undefined): () => void;
  subscribe(listener: () => void): () => void;
}
