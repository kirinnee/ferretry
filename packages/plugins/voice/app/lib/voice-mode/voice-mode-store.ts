/**
 * Which ferrets this page is in voice mode with, and the one sentence left behind when a voice mode ended on its own.
 *
 * Voice mode is drawn in two places that cannot see each other: the Talk button in the composer's tools (which starts it,
 * shows what it is doing and stops it) and the runner beside the composer (which runs it and draws nothing of its own: the
 * chat itself shows what was heard, as the person's message, and what is said back). This store is the one fact they share,
 * held per page by `voiceSurfaces`. It holds no audio, no words and no secret: only "on or off", which engine, the machine's
 * name, sentences, what the runner is doing right now (`status`), and the sound output the button opened inside the tap (a
 * browser lets sound start only from one, so the runner that starts later takes it from here instead of making its own).
 *
 * ONE ENGINE. Voice mode listens on the MACHINE only (r11 S3, owner 2026-12-12): there is no phone engine to hand the loop to,
 * so a machine that cannot be reached, or a stream that is lost, ends in a notice with Retry (or a reconnect), never in this
 * phone's own speech.
 */
import { holdDeviceBusy } from '@ferretry/app';
import { useSyncExternalStore } from 'react';
import type { LiveSink } from './live-lines.ts';
import {
  BEHIND_END_NOTICE,
  MAYBE_END_NOTICE,
  OFF,
  STARTING_STATUS,
  type SpeechOffer,
  type VoiceModeState,
  type VoiceModeStatus,
  type VoiceModeStore,
} from './voice-mode-state.ts';

export type { SpeechOffer, VoiceModeState, VoiceModeStatus, VoiceModeStore };

/** What an ending call says about the words the person said last, or nothing when none are in doubt. */
function lastWordsNotice(call: VoiceModeState): string | undefined {
  if (call.status.behind === true) return BEHIND_END_NOTICE;
  const open = (call.drafts ?? []).filter(
    draft => draft.text.trim() !== '' && draft.sendId === undefined && draft.notSent === undefined,
  );
  if (open.some(draft => !draft.final || draft.held === true)) return BEHIND_END_NOTICE;
  return open.length > 0 ? MAYBE_END_NOTICE : undefined;
}

/** A fresh session name: URL-safe and inside the stream's limit for one. */
const newVoiceSession = (): string => `vm-${globalThis.crypto.randomUUID()}`;

export function createVoiceModeStore(mint: () => string = newVoiceSession): VoiceModeStore {
  let states: ReadonlyMap<string, VoiceModeState> = new Map();
  const sinks = new Map<string, LiveSink>();
  const cutListeners = new Map<string, Set<(kind?: 'retire') => boolean | undefined>>();
  const levels = new Map<string, number>();
  const listeners = new Set<() => void>();
  /** Bumped by each claim and each started call: an older claim is no longer the latest. */
  let latest = 0;
  /** Held while any ferret is in a call, so that nothing opens by itself over it. Every start and every end comes through `set`. */
  let freeDevice: (() => void) | undefined;
  const stillLatest = (mine: number) => () => mine === latest;
  const set = (ferretId: string, next: VoiceModeState): void => {
    if (next.active && states.get(ferretId)?.active !== true) latest += 1;
    const copy = new Map(states);
    if (next === OFF) copy.delete(ferretId);
    else copy.set(ferretId, next);
    states = copy;
    if ([...copy.values()].some(state => state.active)) freeDevice ??= holdDeviceBusy('call');
    else {
      freeDevice?.();
      freeDevice = undefined;
    }
    for (const listener of [...listeners]) listener();
  };
  return {
    get: ferretId => states.get(ferretId) ?? OFF,
    claim: () => stillLatest(++latest),
    start: (ferretId, machine, player) =>
      set(ferretId, {
        active: true,
        machine,
        notice: null,
        session: mint(),
        muted: false,
        status: STARTING_STATUS,
        replyMuted: false,
        ...(player === undefined ? {} : { player }),
      }),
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
      if (
        was.state === status.state &&
        was.voice === status.voice &&
        was.sentence === status.sentence &&
        was.outcome?.turn === status.outcome?.turn &&
        was.outcome?.sentence === status.outcome?.sentence &&
        was.reconnecting === status.reconnecting &&
        was.micStarting === status.micStarting &&
        was.micPaused === status.micPaused &&
        was.behind === status.behind
      )
        return;
      set(ferretId, { ...current, status });
    },
    setKept: (ferretId, kept) => {
      const current = states.get(ferretId);
      if (current === undefined || !current.active) return;
      const was = current.kept;
      if (was?.streamId === kept?.streamId && was?.turn === kept?.turn && was?.words === kept?.words) return;
      const { kept: _old, ...rest } = current;
      set(ferretId, kept === null ? rest : { ...rest, kept });
    },
    setDrafts: (ferretId, drafts) => {
      const current = states.get(ferretId);
      if (current === undefined || !current.active) return;
      const was = current.drafts ?? [];
      if (was === drafts || (was.length === 0 && drafts.length === 0)) return;
      const { drafts: _old, ...rest } = current;
      set(ferretId, drafts.length === 0 ? rest : { ...rest, drafts });
    },
    end: (ferretId, notice, offer, retry, stopped) => {
      const current = states.get(ferretId);
      levels.delete(ferretId);
      if (current === undefined && notice === undefined) return;
      if (current !== undefined && !current.active && notice === undefined) return;
      // Ending the call with the person's last words not yet a message (the machine was late with them, holds them, or has not
      // finished the sentence): they are not sent, and the notice says so. Final words with no send id are in the act of being
      // sent: "may not have been". Words with a send id are a message already, and a greyed other voice is not the person's.
      // A sentence the caller gives (the machine closed it, the ferret stopped, the microphone was refused) stands first; the words come after.
      const words = current?.active === true ? lastWordsNotice(current) : undefined;
      const said = notice === undefined ? words : words === undefined ? notice : `${notice} ${words}`;
      set(
        ferretId,
        said === undefined
          ? OFF
          : {
              active: false,
              machine: current?.machine ?? '',
              notice: said,
              session: '',
              muted: false,
              status: STARTING_STATUS,
              replyMuted: false,
              ...(offer === undefined ? {} : { offer }),
              ...(retry === true ? { retry: true as const } : {}),
              ...(stopped === true ? { stopped: true as const } : {}),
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
    cutLive: (ferretId, kind) => {
      let applied = true;
      for (const listener of [...(cutListeners.get(ferretId) ?? [])]) if (listener(kind) === false) applied = false;
      return applied;
    },
    onCut: (ferretId, listener) => {
      const held = cutListeners.get(ferretId) ?? new Set<(kind?: 'retire') => boolean | undefined>();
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
