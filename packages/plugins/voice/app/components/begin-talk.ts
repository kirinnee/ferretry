/**
 * WHAT PRESSING TALK DOES, on the machine only (r11 S3, owner decisions D1-D3). The Talk button and the Retry button of a notice
 * run this one function, so both ask the machine the same way:
 *
 *   1. The machine's speech is installed: voice mode starts on it.
 *   2. It is not installed: Talk STARTS THE INSTALL (D2) and says how big it is; the notice above the composer shows the progress and
 *      starts voice mode itself the moment speech is ready (`speech-install-offer.tsx`).
 *   3. The machine cannot be reached: a notice that says so, with Retry. Nothing on this phone is started instead: no browser
 *      recognition, no on-device engine (the phone keeps only its own REPLY voice).
 *
 * The sound output is made HERE, before anything is awaited: a browser (iOS above all) lets sound start only inside a tap. This device's own
 * voice is let in here for the same reason, and only for a person who chose it to read the replies (`unlockDeviceVoice`).
 */
import { installVoiceEngine, readVoiceEngine } from '../features/settings/voice-engine-api.ts';
import { unlockVoiceOutput } from '../lib/stream/media-output.ts';
import { unlockDeviceVoice } from '../lib/voice-chat/speech-synthesis.ts';
import type { ReplyPlayer } from '../lib/stream/voice-stream.ts';
import { apiClientOver, type VoicePluginClient } from '../shell-voice.ts';
import { ferretIsStopped, STOPPED_SENTENCE } from '../lib/voice-mode/ferret-stopped.ts';
import { unreachableSentence } from '../lib/voice-mode/turn-loss.ts';
import type { VoiceModeStore } from '../lib/voice-mode/voice-mode-store.ts';

/** A browser without audio has no player: the device's own voice reads and nothing else changes. */
function tryPlayer(create: () => ReplyPlayer): ReplyPlayer | undefined {
  try {
    return create();
  } catch {
    return undefined;
  }
}

export interface BeginVoiceModeOptions {
  readonly store: VoiceModeStore;
  readonly ferretId: string;
  readonly client: Pick<VoicePluginClient, 'call'> & Partial<Pick<VoicePluginClient, 'socket'>>;
  readonly createPlayer: () => ReplyPlayer;
}

/** Starts voice mode with this ferret, from inside a tap. Never throws: every failure is a notice. */
export async function beginVoiceMode({ store, ferretId, client, createPlayer }: BeginVoiceModeOptions): Promise<void> {
  // inside the tap: a browser lets sound start only from a gesture; a refused play is logged as a code, never its message
  unlockVoiceOutput(undefined, code => console.warn(`voice: sound output: ${code}`));
  unlockDeviceVoice(() => console.warn('voice: this device refused to let its own voice begin'));
  const player = tryPlayer(createPlayer);
  // The machine is asked before anything happens: whatever an answer says (ready, installing, stopped, a failure), one
  // that arrives after a newer press or a newer call does nothing, so it never ends or closes what replaced it.
  const current = store.claim();
  let taken = false;
  try {
    // A stopped ferret takes no message: say so, with Resume, instead of listening to nobody.
    const stopped = await ferretIsStopped(client, ferretId);
    if (!current()) return;
    if (stopped) {
      store.end(ferretId, STOPPED_SENTENCE, undefined, undefined, true);
      return;
    }
    const api = apiClientOver(client as VoicePluginClient);
    let view = await readVoiceEngine(api);
    // D2: the machine has no speech, so Talk starts the install (an install already going is just followed).
    if (view.state !== 'ready' && view.state !== 'installing') view = await installVoiceEngine(api);
    if (!current()) return;
    if (view.state === 'ready') {
      store.start(ferretId, view.machine, player);
      taken = true;
    } else {
      store.end(
        ferretId,
        view.state === 'installing'
          ? `Installing speech on ${view.machine}…`
          : (view.failure?.sentence ?? `Voice mode needs speech installed on ${view.machine}.`),
        {
          machine: view.machine,
          sizeBytes: view.sizeBytes,
          installing: view.state === 'installing',
          stale: () => !current(),
        },
      );
    }
  } catch {
    if (current()) store.end(ferretId, unreachableSentence('Your machine'), undefined, true);
  } finally {
    if (!taken) player?.close();
  }
}
