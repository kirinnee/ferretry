/**
 * Which ferrets this page is in voice mode with, which engine each is on, and the one sentence left behind when a voice
 * mode ended on its own.
 *
 * Voice mode is drawn in two places that cannot see each other: the Talk button in the composer's tools (which starts it,
 * shows what it is doing and stops it) and the runner beside the composer (which runs it and draws nothing of its own: the
 * chat itself shows what was heard, as the person's message, and what is said back). This store is the one fact they share,
 * held per page by `voiceSurfaces`. It holds no audio, no words and no secret: only "on or off", which engine, the machine's
 * name, sentences, what the runner is doing right now (`status`), and the sound output the button opened inside the tap (a
 * browser lets sound start only from one, so the runner that starts later takes it from here instead of making its own).
 *
 * TWO ENGINES. `machine` (the default) is the machine's speech over the voice stream. `phone` is this device's own
 * dictation engine and voice: it is only ever a fallback, and `banner` is the sentence that says why (the machine could not
 * be reached, was lost mid-chat, or the person asked for audio to stay on this phone). A phone engine without a banner
 * cannot exist, so the person is never on it without being told.
 */
import { useSyncExternalStore } from 'react';
import type { StreamState } from '../../../contract/index.ts';
import type { ReplyPlayer } from '../stream/voice-stream.ts';
import type { LiveDraft } from './draft.ts';
import type { LiveSink } from './live-lines.ts';
import type { SettingsTarget } from './phone-listener.ts';

/** What the notice offers when the machine has no speech: its name, the download's size, and whether an install is already going. */
export interface SpeechOffer {
  readonly machine: string;
  readonly sizeBytes: number;
  readonly installing: boolean;
}

type VoiceModeEngine = 'machine' | 'phone';

/** What the runner is doing while voice mode is on: what the Talk button shows and says. */
export interface VoiceModeStatus {
  /** What the machine (or this phone's engine) is doing: loading, listening, hearing, working, or muted (the mic sends nothing). */
  readonly state: StreamState;
  /** Whose voice is being heard right now: the machine's, this device's own, or no one's. */
  readonly voice: 'machine' | 'device' | 'none';
  /** The same, in one sentence: the Talk button's tooltip and its screen-reader announcement. */
  readonly sentence: string;
}

/** Before the runner has said anything. */
const STARTING_STATUS: VoiceModeStatus = { state: 'loading', voice: 'none', sentence: 'Starting voice mode…' };

export interface VoiceModeState {
  readonly active: boolean;
  /** Which engine runs the loop while `active`. */
  readonly engine: VoiceModeEngine;
  /** The machine the voice goes to (named in the panel); empty while off. */
  readonly machine: string;
  /** Why the loop is on the phone, while it is: shown in the panel for as long as it is. `null` on the machine. */
  readonly banner: string | null;
  /** Why voice mode is not running, when it stopped by itself or could not start. Cleared by Dismiss or the next start. */
  readonly notice: string | null;
  /** With `notice`: the machine has no speech, and the notice carries the button that installs it. */
  readonly offer?: SpeechOffer;
  /** With `notice`: nothing can run voice mode as it is, so the notice carries a button to Settings › Voice mode for this machine. */
  readonly toSettings?: SettingsTarget;
  /** The sound output created inside the tap that started voice mode; the panel plays the machine's voice through it. */
  readonly player?: ReplyPlayer;
  /**
   * This voice-mode session's name, minted when it started and kept until it ends: a stream that drops and reopens inside it
   * says the same one, so the machine's entry message is not sent again. Empty while off.
   */
  readonly session: string;
  /**
   * Whether the PERSON pressed Mute. It lives here, not in either panel, so a handoff between engines (the machine's panel
   * to the phone's, in either direction) keeps it: the engine that takes over honours it before it opens a microphone.
   */
  readonly muted: boolean;
  /** What the runner is doing now. Starts as "loading"; replaced by `setStatus`. */
  readonly status: VoiceModeStatus;
  /**
   * Whether the PERSON pressed "Mute reply voice": the reply text still arrives in the chat, and nothing is spoken (neither the
   * machine's voice nor this device's). Like `muted` it lives here so a handoff between engines keeps it; a new voice mode starts
   * with the voice on.
   */
  readonly replyMuted: boolean;
  /** The grey bubbles of what the machine hears while the person talks (`draft.ts`); screen-only, drawn above the composer. Absent when none. */
  readonly drafts?: readonly LiveDraft[];
  /** The loop is on the phone because the LINK could not carry the machine's stream (not by choice, not because the machine was lost): only then may it go back. */
  readonly viaLink?: boolean;
}

const OFF: VoiceModeState = {
  active: false,
  engine: 'machine',
  machine: '',
  banner: null,
  notice: null,
  session: '',
  muted: false,
  status: STARTING_STATUS,
  replyMuted: false,
};

/** A fresh session name: URL-safe and inside the stream's limit for one. */
const newVoiceSession = (): string => `vm-${globalThis.crypto.randomUUID()}`;

export interface VoiceModeStore {
  get(ferretId: string): VoiceModeState;
  /** Starts voice mode on the machine, or on the phone when `onPhone` says why. `player` is the sound output made inside the tap. */
  start(ferretId: string, machine: string, onPhone?: string, player?: ReplyPlayer): void;
  /** The machine's loop was lost: the same panel carries on, on the phone, and `why` is said in it. */
  fallBack(ferretId: string, why: string, viaLink?: boolean): void;
  /** The link got better and stayed better: the loop goes back to the machine (only a loop that left because of the link), keeping its session and Mute. */
  reopen(ferretId: string): void;
  /** The person's Mute / Unmute. Kept across a handoff between engines; a new voice mode starts unmuted. */
  setMuted(ferretId: string, muted: boolean): void;
  /** The person's Mute reply voice / Unmute reply voice. Kept across a handoff between engines; a new voice mode starts with the voice on. */
  setReplyMuted(ferretId: string, replyMuted: boolean): void;
  /**
   * The microphone's level right now, 0 (silence) to 1, as the runner measures it: what the waveform in the composer draws. It is
   * NOT state (it changes ~20 times a second and re-renders nothing): whoever draws it reads the latest with `level` on its own clock.
   */
  setLevel(ferretId: string, level: number): void;
  level(ferretId: string): number;
  /** The runner says what it is doing; the Talk button shows it. A change only: the same status again re-renders nothing. */
  setStatus(ferretId: string, status: VoiceModeStatus): void;
  /** The runner says which live drafts to draw now (none: `[]`). The same list again re-renders nothing. */
  setDrafts(ferretId: string, drafts: readonly LiveDraft[]): void;
  /** Ends voice mode for the ferret. `notice` is shown above the composer until it is dismissed. */
  end(ferretId: string, notice?: string, offer?: SpeechOffer, toSettings?: SettingsTarget): void;
  dismiss(ferretId: string): void;
  /** The panel's machine voice for live lines (`null` when it goes). Not part of what is drawn, so it never re-renders anything. */
  attachLive(ferretId: string, sink: LiveSink | null): void;
  /** The machine voice live lines go to, while the panel has one. */
  live(ferretId: string): LiveSink | undefined;
  /** The person cut the voice off (talked over it, typed, or muted it): everything the turn still had to say is dropped, on every listener. */
  cutLive(ferretId: string): void;
  /** Hears {@link cutLive} for this ferret. Returns how to stop. */
  onCut(ferretId: string, listener: () => void): () => void;
  subscribe(listener: () => void): () => void;
}

export function createVoiceModeStore(mint: () => string = newVoiceSession): VoiceModeStore {
  let states: ReadonlyMap<string, VoiceModeState> = new Map();
  const sinks = new Map<string, LiveSink>();
  const cutListeners = new Map<string, Set<() => void>>();
  const levels = new Map<string, number>();
  const listeners = new Set<() => void>();
  const set = (ferretId: string, next: VoiceModeState): void => {
    const copy = new Map(states);
    if (next === OFF) copy.delete(ferretId);
    else copy.set(ferretId, next);
    states = copy;
    for (const listener of [...listeners]) listener();
  };
  return {
    get: ferretId => states.get(ferretId) ?? OFF,
    start: (ferretId, machine, onPhone, player) =>
      set(ferretId, {
        active: true,
        engine: onPhone === undefined ? 'machine' : 'phone',
        machine,
        banner: onPhone ?? null,
        notice: null,
        session: mint(),
        muted: false,
        status: STARTING_STATUS,
        replyMuted: false,
        ...(player === undefined ? {} : { player }),
      }),
    fallBack: (ferretId, why, viaLink = false) => {
      const current = states.get(ferretId);
      if (current === undefined || !current.active || current.engine === 'phone') return;
      set(ferretId, { ...current, engine: 'phone', banner: why, ...(viaLink ? { viaLink: true } : {}) });
    },
    reopen: ferretId => {
      const current = states.get(ferretId);
      if (current === undefined || !current.active || current.engine !== 'phone' || current.viaLink !== true) return;
      // The sound output made in the tap was closed when the machine's panel left: the panel makes a new one.
      const { player: _closed, viaLink: _link, ...rest } = current;
      set(ferretId, { ...rest, engine: 'machine', banner: null });
    },
    setMuted: (ferretId, muted) => {
      const current = states.get(ferretId);
      if (current === undefined || !current.active || current.muted === muted) return;
      set(ferretId, { ...current, muted });
    },
    setReplyMuted: (ferretId, replyMuted) => {
      const current = states.get(ferretId);
      if (current === undefined || !current.active || current.replyMuted === replyMuted) return;
      set(ferretId, { ...current, replyMuted });
    },
    setLevel: (ferretId, level) => {
      const next = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
      levels.set(ferretId, next);
    },
    level: ferretId => levels.get(ferretId) ?? 0,
    setStatus: (ferretId, status) => {
      const current = states.get(ferretId);
      if (current === undefined || !current.active) return;
      const was = current.status;
      if (was.state === status.state && was.voice === status.voice && was.sentence === status.sentence) return;
      set(ferretId, { ...current, status });
    },
    setDrafts: (ferretId, drafts) => {
      const current = states.get(ferretId);
      if (current === undefined || !current.active) return;
      const was = current.drafts ?? [];
      if (was === drafts || (was.length === 0 && drafts.length === 0)) return;
      const { drafts: _old, ...rest } = current;
      set(ferretId, drafts.length === 0 ? rest : { ...rest, drafts });
    },
    end: (ferretId, notice, offer, toSettings) => {
      const current = states.get(ferretId);
      levels.delete(ferretId);
      if (current === undefined && notice === undefined) return;
      if (current !== undefined && !current.active && notice === undefined) return;
      set(
        ferretId,
        notice === undefined
          ? OFF
          : {
              active: false,
              engine: 'machine',
              machine: current?.machine ?? '',
              banner: null,
              notice,
              session: '',
              muted: false,
              status: STARTING_STATUS,
              replyMuted: false,
              ...(offer === undefined ? {} : { offer }),
              ...(toSettings === undefined ? {} : { toSettings }),
            },
      );
    },
    dismiss: ferretId => {
      const current = states.get(ferretId);
      if (current === undefined || current.active) return;
      set(ferretId, OFF);
    },
    attachLive: (ferretId, sink) => {
      if (sink === null) sinks.delete(ferretId);
      else sinks.set(ferretId, sink);
    },
    live: ferretId => sinks.get(ferretId),
    cutLive: ferretId => {
      for (const listener of [...(cutListeners.get(ferretId) ?? [])]) listener();
    },
    onCut: (ferretId, listener) => {
      const held = cutListeners.get(ferretId) ?? new Set<() => void>();
      held.add(listener);
      cutListeners.set(ferretId, held);
      return () => {
        held.delete(listener);
      };
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** This ferret's voice mode, as it is now. */
export function useVoiceMode(store: VoiceModeStore, ferretId: string): VoiceModeState {
  return useSyncExternalStore(
    store.subscribe,
    () => store.get(ferretId),
    () => OFF,
  );
}
