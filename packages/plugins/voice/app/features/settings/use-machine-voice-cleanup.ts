/**
 * This machine's dictation cleanup settings (`voice.yaml` › `postProcessing`), read once per machine and
 * again whenever the file moves, and written back through the configuration-file routes against the
 * etag just read. An edit that loosens what leaves the machine (turning on the conversation context)
 * is HELD by the daemon until the owner confirms it; the answer says so rather than pretending it applied.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DaemonConnection } from '../../shell-voice.ts';
import { useConfigChangeCounter, useDaemonClient } from '../../lib/voice-store.tsx';
import {
  DEFAULT_VOICE_CLEANUP,
  readVoiceCleanup,
  type VoiceCleanup,
  type VoiceCleanupPatch,
  withVoiceCleanup,
} from '../../lib/stt/voice-cleanup.ts';
import { fileIsPending, HELD_SAVE_WORDS, readConfigFile, writeConfigFile } from '../../shell-voice.ts';
import { VOICE_FILE } from '../fleet/setup/voice-default.ts';
import { changeRefusalSentence, heldSaveWords } from '../../shell-voice.ts';

export type VoiceCleanupSave =
  | { readonly kind: 'applied' }
  | { readonly kind: 'pending'; readonly message: string }
  | { readonly kind: 'refused'; readonly message: string };

export interface MachineVoiceCleanup {
  /** What the machine has, or the defaults while unread or unreadable. */
  readonly cleanup: VoiceCleanup;
  /** True once the file has been read for this machine. */
  readonly loaded: boolean;
  /** The shared held words while `voice.yaml` holds a change for the owner (the settings above are then what is saved, not what is in effect); else null. */
  readonly waiting: string | null;
  /** A read that failed (on opening, or again after a save), on its own line; it changes neither a save's answer nor the settings shown. */
  readonly readProblem: string | null;
  save(patch: VoiceCleanupPatch): Promise<VoiceCleanupSave>;
}

export function useMachineVoiceCleanup(daemon: DaemonConnection | undefined): MachineVoiceCleanup {
  const createClient = useDaemonClient();
  const [state, setState] = useState<{
    readonly daemonId: string;
    readonly cleanup: VoiceCleanup | null;
    readonly pending: boolean;
    readonly problem: string | null;
  } | null>(null);
  // Bumped when the kernel says voice.yaml moved (confirmed, discarded or edited elsewhere) and after a save: read the file again.
  const [again, setAgain] = useState(0);
  const latest = useRef(daemon);
  latest.current = daemon;
  const daemonId = daemon?.daemonId;
  const moved = useConfigChangeCounter(daemonId ?? ('' as DaemonConnection['daemonId']), ['voice']);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` and `again` are the re-read triggers
  useEffect(() => {
    const target = latest.current;
    if (daemonId === undefined || target === undefined) return;
    let live = true;
    void createClient(target)
      .then(async client => {
        const file = await readConfigFile(client, VOICE_FILE);
        return { cleanup: readVoiceCleanup(file.text), pending: fileIsPending(file), problem: null };
      })
      .catch((cause: unknown) => ({
        cleanup: null,
        pending: false,
        problem: `Could not read voice.yaml: ${cause instanceof Error ? cause.message : String(cause)}`,
      }))
      .then(found => {
        if (!live) return;
        // A read that fails keeps what was shown before for this machine (a save's answer is never undone by it).
        setState(known => {
          const same = known !== null && known.daemonId === daemonId ? known : null;
          return found.problem === null || same === null ? { daemonId, ...found } : { ...same, problem: found.problem };
        });
      });
    return () => {
      live = false;
    };
  }, [createClient, daemonId, moved, again]);

  // The kernel's own frame for voice.yaml: read again (the machine's file moved).
  useEffect(() => {
    const target = latest.current;
    if (daemonId === undefined || target === undefined) return;
    let live = true;
    let stop: (() => void) | undefined;
    void createClient(target)
      .then(client => {
        const listen = (client as { onFileChanged?: (path: string, listener: () => void) => () => void }).onFileChanged;
        if (live && listen !== undefined) stop = listen.call(client, VOICE_FILE, () => setAgain(known => known + 1));
      })
      .catch(() => undefined);
    return () => {
      live = false;
      stop?.();
    };
  }, [createClient, daemonId]);

  const save = useCallback(
    async (patch: VoiceCleanupPatch): Promise<VoiceCleanupSave> => {
      const target = latest.current;
      if (target === undefined) return { kind: 'refused', message: 'No machine is selected.' };
      try {
        const client = await createClient(target);
        const file = await readConfigFile(client, VOICE_FILE);
        const text = withVoiceCleanup(file.text, patch);
        if (text === null) {
          return { kind: 'refused', message: 'voice.yaml has a problem; fix it in the Files panel first.' };
        }
        const written = await writeConfigFile(client, VOICE_FILE, text, file.etag);
        // The answer is the PUT's alone; the read below says separately when it fails.
        setState({
          daemonId: target.daemonId,
          cleanup: readVoiceCleanup(text),
          pending: written.outcome === 'pending',
          problem: null,
        });
        setAgain(known => known + 1);
        // A change that was ALREADY waiting makes the person's own change wait with it (`joined`).
        return written.outcome === 'pending'
          ? { kind: 'pending', message: heldSaveWords(written.pending?.changes, fileIsPending(file)) }
          : { kind: 'applied' };
      } catch (cause) {
        return { kind: 'refused', message: changeRefusalSentence(cause) };
      }
    },
    [createClient],
  );

  const current = state !== null && state.daemonId === daemonId ? state.cleanup : null;
  const mine = state !== null && state.daemonId === daemonId ? state : null;
  return {
    cleanup: current ?? DEFAULT_VOICE_CLEANUP,
    loaded: current !== null,
    waiting: mine?.pending === true ? HELD_SAVE_WORDS : null,
    readProblem: mine?.problem ?? null,
    save,
  };
}
