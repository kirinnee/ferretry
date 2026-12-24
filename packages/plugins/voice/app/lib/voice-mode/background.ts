import { useEffect, useRef } from 'react';
import { holdVoiceOutput, wakeVoiceOutput } from '../stream/media-output.ts';
import { useVoiceMode, type VoiceModeStore } from './voice-mode-store.ts';

/**
 * VOICE MODE IN THE BACKGROUND (V-11): what the page asks of the phone so voice mode keeps going where the phone allows it.
 *
 *  - B-1 the AUDIO SESSION: while voice mode is on, `navigator.audioSession.type` is `play-and-record` (iOS 17+ Safari), so the
 *    system does not treat the page's sound as ambient; what it was is put back on End. A browser without the API gets nothing.
 *  - B-2 the MEDIA SESSION: the lock screen and the notification tray show "Voice mode", the ferret and "Ferretry", with Pause =
 *    mute, Play = unmute and Stop = End. A browser without one gets nothing.
 *
 * Both take their browser object as an argument, so a suite drives them without a browser. Whether a phone honours either is
 * not known from here (T-2, `docs/voice/voice-mode.md`).
 */

const ignore = (): void => undefined;

/** The part of `navigator` the audio session needs. */
export interface AudioSessionNavigator {
  readonly audioSession?: { type: string };
}

/** Sets the audio session to `play-and-record` until the returned call is made, which puts back what it was. */
export function holdAudioSession(nav: AudioSessionNavigator): () => void {
  const session = nav.audioSession;
  if (session === undefined) return ignore;
  let before: string | undefined;
  try {
    before = session.type;
    session.type = 'play-and-record';
  } catch {
    // A browser that refuses the type: voice mode is the same, the sound may just be treated as ambient.
  }
  return () => {
    try {
      if (before !== undefined) session.type = before;
    } catch {
      // Nothing to put back.
    }
  };
}

/** The part of `navigator.mediaSession` the lock-screen controls need. */
export interface MediaSessionLike {
  metadata: unknown;
  playbackState: string;
  setActionHandler(action: string, handler: (() => void) | null): void;
}

/** The part of `navigator` the media session needs. */
export interface MediaSessionNavigator {
  readonly mediaSession?: MediaSessionLike;
}

/** The browser's `MediaMetadata`, narrowed. */
export type MetadataConstructor = new (init: { title: string; artist: string; album: string }) => unknown;

export interface MediaControls {
  /** The ferret's name, shown as the artist. */
  readonly artist: string;
  readonly mute: () => void;
  readonly unmute: () => void;
  readonly end: () => void;
}

export interface HeldMediaSession {
  /** The playback state follows Mute: playing while the microphone is open, paused while it is not. */
  setMuted(muted: boolean): void;
  /** The lock screen names another ferret (a rename, or a name that arrived late) without letting go of the audio or the controls. */
  setArtist(artist: string): void;
  /** Clears the metadata, the handlers and the state. */
  release(): void;
}

const ACTIONS = ['pause', 'play', 'stop'] as const;

/** Shows the lock-screen controls until {@link HeldMediaSession.release}. */
export function holdMediaSession(
  nav: MediaSessionNavigator,
  Metadata: MetadataConstructor | undefined,
  controls: MediaControls,
): HeldMediaSession {
  const session = nav.mediaSession;
  if (session === undefined) return { setMuted: ignore, setArtist: ignore, release: ignore };
  const handlers = { pause: controls.mute, play: controls.unmute, stop: controls.end };
  const set = (action: (typeof ACTIONS)[number], handler: (() => void) | null): void => {
    try {
      session.setActionHandler(action, handler);
    } catch {
      // An action this browser does not know is simply not offered.
    }
  };
  let artist = controls.artist;
  const show = (): void => {
    if (Metadata !== undefined) session.metadata = new Metadata({ title: 'Voice mode', artist, album: 'Ferretry' });
  };
  show();
  for (const action of ACTIONS) set(action, handlers[action]);
  session.playbackState = 'playing';
  return {
    setMuted: muted => {
      session.playbackState = muted ? 'paused' : 'playing';
    },
    setArtist: next => {
      if (next === artist) return;
      artist = next;
      show();
    },
    release: () => {
      session.metadata = null;
      session.playbackState = 'none';
      for (const action of ACTIONS) set(action, null);
    },
  };
}

/**
 * Holds both for as long as voice mode is on for this ferret (either engine: a handoff between them keeps it), and pauses the
 * page's `<audio>` element when it ends. `artist` is the ferret's name.
 */
export function useBackgroundVoice(store: VoiceModeStore, ferretId: string, artist: string): void {
  const { active, muted } = useVoiceMode(store, ferretId);
  const media = useRef<HeldMediaSession | null>(null);
  const mutedNow = useRef(muted);
  mutedNow.current = muted;
  const artistNow = useRef(artist);
  artistNow.current = artist;
  useEffect(() => {
    if (!active || typeof navigator === 'undefined') return undefined;
    const releaseAudio = holdAudioSession(navigator as AudioSessionNavigator);
    const releaseOutput = holdVoiceOutput();
    // The OS may have paused the element while the page was away: coming back plays it again.
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') wakeVoiceOutput();
    };
    document.addEventListener('visibilitychange', onVisible);
    const held = holdMediaSession(
      navigator as MediaSessionNavigator,
      (globalThis as { MediaMetadata?: MetadataConstructor }).MediaMetadata,
      {
        artist: artistNow.current,
        mute: () => store.setMuted(ferretId, true),
        unmute: () => {
          wakeVoiceOutput();
          store.setMuted(ferretId, false);
        },
        end: () => store.end(ferretId),
      },
    );
    held.setMuted(mutedNow.current);
    media.current = held;
    return () => {
      media.current = null;
      document.removeEventListener('visibilitychange', onVisible);
      held.release();
      releaseAudio();
      releaseOutput();
    };
  }, [active, ferretId, store]);
  useEffect(() => media.current?.setMuted(muted), [muted]);
  // A name that changes mid-call only changes the words on the lock screen: the audio session and the output stay held.
  useEffect(() => media.current?.setArtist(artist), [artist]);
}
