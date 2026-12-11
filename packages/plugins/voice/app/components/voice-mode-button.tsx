/**
 * The Voice mode button in the composer's tools (`composer.tools`): starts hands-free chat with THIS ferret.
 *
 * It shows the icon AND the word "Talk" at every width: an icon alone was never found, and a phone shows no tooltip.
 *
 * It asks the machine whether its speech is installed before it hides anything, so a machine without speech installed
 * leaves the composer where it is and says why in one sentence above it, with a button that installs it (speech-install-offer.tsx).
 * It never installs by itself: the person presses that button.
 *
 * THE PHONE'S OWN ENGINE is only ever the fallback: a machine that cannot be reached on press starts voice mode on the
 * phone with a banner that says so, and so does the person's choice to keep audio on this phone (Settings › Voice › Voice
 * mode), which is the one case the machine is not asked at all. A slow link (high performance mode, read from Connections)
 * is the second: the machine is not asked and its voice stream (~34 kB/s each way) is never opened.
 *
 * The sound output is made HERE, before anything is awaited: a browser (iOS above all) lets sound start only inside a tap,
 * and the panel that plays the machine's reply voice starts later. It is handed to the panel through the store.
 */
import { linkModePort } from '@ferretry/plugin-connections/contract';
import { AudioLines } from 'lucide-react';
import { useState } from 'react';
import { readVoiceEngine } from '../features/settings/voice-engine-api.ts';
import { createVoiceModePlayer } from '../lib/stream/reply-player.ts';
import { unlockVoiceOutput } from '../lib/stream/media-output.ts';
import type { ReplyPlayer } from '../lib/stream/voice-stream.ts';
import { keptOnPhoneBanner, slowLinkBanner, unreachableBanner } from '../lib/voice-mode/phone-loop.ts';
import { useVoiceMode, type VoiceModeStore } from '../lib/voice-mode/voice-mode-store.ts';
import { apiClientOver, Button, type VoicePluginClient } from '../shell-voice.ts';

export interface VoiceModeButtonProps {
  readonly ferretId: string;
  readonly store: VoiceModeStore;
  readonly client: VoicePluginClient;
  /** This device's choice to keep audio on the phone: voice mode then never asks the machine. */
  readonly keepOnPhone?: boolean;
  /** A suite supplies its own sound output; the page uses the browser's. */
  readonly createPlayer?: () => ReplyPlayer;
}

/** A browser without audio has no player: the device's own voice reads and nothing else changes. */
function tryPlayer(create: () => ReplyPlayer): ReplyPlayer | undefined {
  try {
    return create();
  } catch {
    return undefined;
  }
}

export function VoiceModeButton({
  ferretId,
  store,
  client,
  keepOnPhone = false,
  createPlayer = createVoiceModePlayer,
}: VoiceModeButtonProps) {
  const state = useVoiceMode(store, ferretId);
  const [checking, setChecking] = useState(false);
  const press = async (): Promise<void> => {
    if (state.active || checking) return;
    // inside the tap: a browser lets sound start only from a gesture; a refused play is logged as a code, never its message
    unlockVoiceOutput(undefined, code => console.warn(`voice: the sound output could not play (${code})`));
    // Read now, not from a render: the mode may have turned on since the last one.
    if (keepOnPhone || linkModePort().linkMode() === 'saver') {
      store.start(ferretId, '', keepOnPhone ? keptOnPhoneBanner : slowLinkBanner);
      return;
    }
    setChecking(true);
    const player = tryPlayer(createPlayer);
    let taken = false;
    try {
      const view = await readVoiceEngine(apiClientOver(client));
      if (view.state === 'ready') {
        store.start(ferretId, view.machine, undefined, player);
        taken = true;
      } else
        store.end(ferretId, `Voice mode needs speech installed on ${view.machine}.`, {
          machine: view.machine,
          sizeBytes: view.sizeBytes,
          installing: view.state === 'installing',
        });
    } catch {
      store.start(ferretId, '', unreachableBanner('Your machine'));
    } finally {
      if (!taken) player?.close();
      setChecking(false);
    }
  };
  return (
    <Button
      aria-label="Start voice mode"
      className="min-h-[44px] min-w-[44px] shrink-0 select-none gap-1 whitespace-nowrap px-2"
      data-voice-mode-start=""
      disabled={state.active || checking}
      onClick={() => void press()}
      size="sm"
      title="Voice mode: talk hands-free"
      type="button"
      variant="ghost"
    >
      <AudioLines aria-hidden="true" className="shrink-0" size={18} />
      <span>Talk</span>
    </Button>
  );
}
