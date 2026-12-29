/**
 * "USE THIS COMPUTER'S VOICE ANYWAY": the person's choice, on this device and for one computer (by its id, never its name), to hear a
 * computer that is too slow to speak without gaps. Kept until they take it back (Settings › Voice › Reply voice) or the computer was
 * measured fast enough: then the choice has no more meaning and is forgotten, so a later slow spell is told again.
 */
import { useEffect, useMemo, useRef } from 'react';
import { daemonOfClient } from '@ferretry/app';
import { readReplyVoice } from '../features/settings/voice-engine-api.ts';
import { withAnyway } from '../lib/voice-chat/live-settings.ts';
import { apiClientOver, type VoicePluginClient } from '../shell-voice.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from './use-live-voice-settings.ts';

/** The choice as Settings shows it, or `undefined` where the page does not know which computer it talks to. */
export function useAnywayChoice(
  client: Partial<VoicePluginClient> | null,
): { readonly on: boolean; readonly set: (on: boolean) => void } | undefined {
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  const machine = client === null ? undefined : daemonOfClient(client as never);
  if (machine === undefined) return undefined;
  return {
    on: settings.anywayOn.includes(machine),
    set: on => update({ anywayOn: withAnyway(settings.anywayOn, machine, on) }),
  };
}

interface AnywayVoice {
  /** Whether the next stream asks for the computer's voice however slow it is. */
  readonly current: () => boolean;
  readonly take: () => void;
}

export function useAnywayVoice(client: Partial<VoicePluginClient>, session: string): AnywayVoice {
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  const machine = daemonOfClient(client as never);
  /** Taken in this call: also where the device could not keep it. */
  const taken = useRef(false);
  const now = useRef({ settings, update, machine, client });
  now.current = { settings, update, machine, client };
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once per call; `session` is the call.
  useEffect(() => {
    taken.current = false;
    const { settings: at, machine: id, client: ask } = now.current;
    if (id === undefined || !at.anywayOn.includes(id) || ask.call === undefined) return undefined;
    let live = true;
    void readReplyVoice(apiClientOver(ask as VoicePluginClient)).then(
      view => {
        if (live && view.state === 'ready' && view.tooSlow === undefined)
          now.current.update({ anywayOn: withAnyway(now.current.settings.anywayOn, id, false) });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [session]);
  return useMemo(
    () => ({
      current: () => {
        const { settings: at, machine: id } = now.current;
        return taken.current || (id !== undefined && at.anywayOn.includes(id));
      },
      take: () => {
        taken.current = true;
        const { settings: at, machine: id, update: keep } = now.current;
        if (id !== undefined) keep({ anywayOn: withAnyway(at.anywayOn, id, true) });
      },
    }),
    [],
  );
}
