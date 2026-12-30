/**
 * THE LINE THAT OFFERS THE LIGHTER MODEL — to a device that never chose an engine and holds today's model,
 * Parakeet 110M. One sentence with the true size of what is still missing on this device, one press that
 * installs it, and one "Not now" that is remembered on this device (`settings.lighterNotNow`). It is drawn
 * twice, by one component: above the engine cards in Settings, and once under a finished dictation in the
 * panel (never before or during one), so a person who has today's model learns of the new one without opening
 * Settings. Nothing downloads until the install press, and nothing of today's model is removed.
 */

import { useOnDeviceInstall } from '../hooks/use-on-device-install.ts';
import { Button } from '../shell-voice.ts';
import { CLASSIC_ENGINE, type DefaultContext, effectiveEngine, lighterOffer } from '../lib/stt/engine-defaults.ts';
import { lightestEngineFits, readDeviceMemoryGb } from '../lib/stt/machine-voice.ts';
import { formatMegabytes } from '../lib/stt/model-store.ts';
import type { OnDeviceVoice } from '../lib/stt/on-device-voice.ts';
import type { OnDeviceVoices } from '../lib/stt/on-device-voices.ts';
import type { SttSettings } from '../lib/stt/stt-settings.ts';

/** The sentence that offers the lighter model. */
export const lighterOfferLine = (name: string, size: string): string =>
  `A lighter model is there: ${size}. ${name} needs less power and makes more mistakes.`;

/** The line and its two presses, for one voice. Draws nothing once the model is installing or installed. */
export function LighterLine({ voice, onNotNow }: { readonly voice: OnDeviceVoice; onNotNow(): void }) {
  const snapshot = useOnDeviceInstall(voice);
  if (snapshot.phase !== 'absent' && snapshot.phase !== 'partial') return null;
  const name = voice.model.shortName;
  return (
    <div className="fy-vs-note flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1" data-lighter-offer="" role="status">
      <span className="min-w-0 flex-1 basis-60">
        {lighterOfferLine(name, formatMegabytes(snapshot.totalBytes - snapshot.downloadedBytes))}
      </span>
      <Button type="button" size="sm" className="min-h-[44px]" onClick={() => void voice.install()}>
        {`Install ${name}`}
      </Button>
      <Button type="button" variant="ghost" size="sm" className="min-h-[44px]" onClick={onNotNow}>
        Not now
      </Button>
    </div>
  );
}

/**
 * The voice the line is about, or `null` when no line is due: the device chose, or is on the browser's voice, or
 * holds nothing of today's, or has TinyASR already, or said "Not now", or has too little memory for any engine.
 */
export const lighterVoiceOf = (
  voices: OnDeviceVoices | null,
  settings: Pick<SttSettings, 'engine' | 'lighterNotNow'>,
  machineDefault: 'parakeet' | 'browser' | null,
  defaults: DefaultContext,
  deviceMemoryGb: number | null = readDeviceMemoryGb(),
): OnDeviceVoice | null => {
  if (settings.lighterNotNow || !lightestEngineFits(deviceMemoryGb)) return null;
  if (effectiveEngine(settings.engine, machineDefault, defaults) !== CLASSIC_ENGINE) return null;
  const offered = lighterOffer(settings.engine, defaults);
  return offered === null ? null : (voices?.get(offered) ?? null);
};
