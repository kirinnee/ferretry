/**
 * HOW THIS DEVICE HEARS YOU — Settings › Voice › Engine (r10 S5).
 *
 * The whole engine list is O15's short fixed-height cards (`engine-card/`), so ten engines read as a grid, not ten
 * 470 px boxes: a name, one line, three bars (speed / accuracy / size) and an Install button. What the old list also did
 * stays, one row each under the cards instead of inside every one of them:
 *   - TRY IT: records a few seconds with the chosen engine and shows what it heard (`engine-trial-control.tsx`);
 *   - REMOVE: a model downloaded earlier is listed with its size and a Remove button, to free the space;
 *   - what the chosen engine means for the audio ("Audio never leaves this device" is said for an on-device one only).
 *
 * Laid out by the settings panel's width (`voice-settings.css`), never the viewport.
 */

import { Radio, ShieldCheck } from 'lucide-react';
import { useOnDeviceInstall } from '../../hooks/use-on-device-install.ts';
import { LighterLine, lighterVoiceOf } from '../../components/lighter-offer.tsx';
import { Button, cn, SelectBox, SettingGroup, SettingRow } from '../../shell-voice.ts';
import { type BrowserRecognitionProvider, BrowserRecognitionSession } from '../../lib/stt/browser-recognition.ts';
import type { BrowserRecognitionSupport } from '../../lib/stt/browser-recognition.ts';
import {
  CLASSIC_ENGINE,
  type DefaultContext,
  defaultOnDeviceEngine,
  effectiveEngine,
  lightEngineFor,
} from '../../lib/stt/engine-defaults.ts';
import { ON_DEVICE_MODELS, type OnDeviceModel } from '../../lib/stt/model-catalog.ts';
import { MEASURED_LANGUAGES, TINY_LANGUAGES, isTinyPackId } from '../../lib/stt/tiny-packs.ts';
import { formatMegabytes } from '../../lib/stt/model-store.ts';
import type { OnDeviceVoice } from '../../lib/stt/on-device-voice.ts';
import type { OnDeviceVoices } from '../../lib/stt/on-device-voices.ts';
import { type DictationEngineId, isOnDeviceEngine } from '../../lib/stt/stt-settings.ts';
import { EngineCardGrid } from '../engine-card/engine-card-grid.tsx';
import { EngineTrialControl, pageClock, TRIAL_EXPLANATION, type TrialClock } from './engine-trial-control.tsx';
import { lightestEngineFits, readDeviceMemoryGb } from '../../lib/stt/machine-voice.ts';
import { NO_ENGINE_FITS, soundSentences } from '../../lib/stt/where-sound-goes.ts';
import { BROWSER_ACTIVE_NOTE, BROWSER_ENGINE_LABEL, NO_ENGINE_NOTE } from './voice-engine-choice.tsx';

export type { TrialClock } from './engine-trial-control.tsx';

const ENGINE_LIST_INTRO =
  'Install as many as you like and try each one. The one in use is what the microphone dictates with on this device.';
const INSTALL_FOOTNOTE =
  'Downloaded once from Hugging Face, checked byte for byte, and kept in this browser. Browsers can clear site data they need room for; if that happens, install it again here.';

/** What a device dictates with until it chooses, when it has a default. */
export const defaultEngineNote = (context: DefaultContext): string => {
  const id = defaultOnDeviceEngine(context);
  const model = ON_DEVICE_MODELS.find(entry => entry.id === id);
  const name = model?.shortName ?? 'its default';
  return id === CLASSIC_ENGINE && context.held.classic !== false
    ? `Nothing chosen yet, so this device dictates with ${name}, which it already has. Choose another any time.`
    : `Nothing chosen yet, so this device dictates with ${name}, after you install it. Choose another any time.`;
};

/** The two-letter codes TinyASR speaks, written out in English ("German"). */
const languageName = (code: string): string => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
};

export const LANGUAGE_HINT = 'TinyASR hears one language at a time';
export const LANGUAGE_EXPLANATION = `Tell TinyASR which language you speak. English, German and Spanish are measured by us; the others are not, so they may make more mistakes than we say. A language it does not have keeps Parakeet 110M, which is English only.`;
const DEVICE_LANGUAGE = '';

/**
 * The active-engine sentence. `computer` is the one that dictates for this device because no engine fits it: then what is chosen here
 * does not run, and the promise that the sound stays is not made.
 */
export const activeEngineNote = (
  engine: DictationEngineId | null,
  context?: DefaultContext,
  computer: string | null = null,
): string => {
  if (computer !== null) {
    const sound = soundSentences({ by: 'computer', name: computer });
    return engine === null ? sound.help : sound.settings;
  }
  if (engine === null) return context === undefined ? NO_ENGINE_NOTE : defaultEngineNote(context);
  if (engine === 'browser') return BROWSER_ACTIVE_NOTE;
  const model = ON_DEVICE_MODELS.find(entry => entry.id === engine);
  return soundSentences({ by: 'engine', name: model?.shortName ?? 'This engine' }).settings;
};

/** A downloaded (or half-downloaded) model, with the one button that frees its space. Draws nothing for any other. */
function DownloadedModel({ voice }: { readonly voice: OnDeviceVoice }) {
  const snapshot = useOnDeviceInstall(voice);
  if (snapshot.phase !== 'installed' && snapshot.phase !== 'partial') return null;
  const partial = snapshot.phase === 'partial';
  const name = voice.model.shortName;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1" data-downloaded={voice.model.id}>
      <span className="min-w-0 flex-1 basis-40 text-ui text-fg">
        {name}
        <span className="text-meta text-muted">
          {partial ? ' · partly downloaded' : ` · ${formatMegabytes(snapshot.totalBytes)}`}
        </span>
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="min-h-[44px]"
        aria-label={`${partial ? 'Discard the partial download of' : 'Remove'} ${name} from this device`}
        onClick={() => void voice.remove()}
      >
        {partial ? 'Discard' : 'Remove'}
      </Button>
    </li>
  );
}

/** Try it for whichever on-device model is chosen, once it is installed. */
function TryOnDevice({ voice, clock }: { readonly voice: OnDeviceVoice; readonly clock: TrialClock }) {
  const snapshot = useOnDeviceInstall(voice);
  if (snapshot.phase !== 'installed')
    return <span className="fy-vs-note">{`Install ${voice.model.shortName} to try it.`}</span>;
  return (
    <EngineTrialControl name={voice.model.shortName} open={options => voice.createSession(options)} clock={clock} />
  );
}

export interface EngineSectionProps {
  /** The chosen engine, or `null` before anyone has chosen. */
  readonly value: DictationEngineId | null;
  onChange(engine: DictationEngineId): void;
  /** Every on-device voice; `null` outside a store, where each model says it is unavailable. */
  readonly voices: OnDeviceVoices | null;
  /** Whether the browser engine works on this page; production reads the page. */
  readonly browserSupport: BrowserRecognitionSupport;
  /** The browser engine, for its Try it. */
  readonly browserProvider: BrowserRecognitionProvider;
  /** Injected by suites; the page's clock otherwise. */
  readonly clock?: TrialClock;
  /** The models to list. The catalog by default; suites list their own. */
  readonly models?: readonly OnDeviceModel[];
  /** What the default engine reads (the language heard and what this device holds): marks the engine used until one is chosen. */
  readonly defaults: DefaultContext;
  /** The language picked, or `null` for the device's own. */
  readonly language: string | null;
  onLanguage(language: string | null): void;
  /** "Not now" was pressed on the lighter-model line. */
  readonly lighterNotNow: boolean;
  onLighterNotNow(): void;
  /** The machine's default engine (`voice.yaml`), which an unset device dictates with; `null` when it names none or is unread. */
  readonly machineDefault?: 'parakeet' | 'browser' | null;
  /** The computer that dictates for this device because no engine fits it, by name; `null` while the device does it itself. */
  readonly computer?: string | null;
  /** `navigator.deviceMemory` in GB, or `null` when the browser does not say. The page's own by default; a suite gives its own. */
  readonly deviceMemoryGb?: number | null;
}

export function EngineSection({
  value,
  onChange,
  voices,
  browserSupport,
  browserProvider,
  clock = pageClock,
  models = ON_DEVICE_MODELS,
  defaults,
  language,
  onLanguage,
  lighterNotNow,
  onLighterNotNow,
  machineDefault = null,
  computer = null,
  deviceMemoryGb = readDeviceMemoryGb(),
}: EngineSectionProps) {
  // No engine fits this device's memory: no Install and no Try it for an on-device engine (Remove stays, below).
  const tooLittleMemory = !lightestEngineFits(deviceMemoryGb);
  const voiceFor = (model: OnDeviceModel): OnDeviceVoice | null => voices?.get(model.id) ?? null;
  // The engine Try it uses, and the card shown as selected: the chosen one, else the one the microphone dictates with
  // (the machine's default, else this device's: Parakeet 110M), the same order dictation reads. Nothing is written until a
  // card is pressed.
  const trialEngine = effectiveEngine(value, machineDefault, defaults);
  // One TinyASR card, the pack of the language in use (and the pack that was chosen, if the language moved since).
  const shownPack = lightEngineFor(defaults.language);
  const shown = models.filter(model => !isTinyPackId(model.id) || model.id === shownPack || model.id === value);
  const offeredVoice = lighterVoiceOf(
    voices,
    { engine: value, lighterNotNow },
    machineDefault,
    defaults,
    deviceMemoryGb,
  );
  const inheritsBrowser = value === null && trialEngine === 'browser';
  const onDevice = computer === null && isOnDeviceEngine(value);
  const trialModel = models.find(model => model.id === trialEngine);
  const trialVoice = trialModel === undefined ? null : voiceFor(trialModel);
  return (
    <SettingGroup label="Engine">
      <SettingRow
        name="How this device hears you"
        hint="Each choice is a speech model and the engine that runs it."
        explanation={`${ENGINE_LIST_INTRO} ${INSTALL_FOOTNOTE}`}
      >
        <div className="fy-vs-body fy-vs-engines" data-engine-section="">
          {offeredVoice === null ? null : <LighterLine voice={offeredVoice} onNotNow={onLighterNotNow} />}
          <EngineCardGrid
            value={trialEngine}
            onChoose={choice => {
              if (choice !== 'off') onChange(choice);
            }}
            voices={voices}
            browserSupport={browserSupport}
            defaultEngine={defaultOnDeviceEngine(defaults)}
            models={shown}
            off={false}
            deviceMemoryGb={deviceMemoryGb}
          />
          <p
            className={cn('fy-vs-note', value === null && computer === null && 'text-muted')}
            data-tone={
              onDevice ? 'ok' : value === 'browser' || inheritsBrowser || computer !== null ? 'warn' : undefined
            }
            role="status"
          >
            {onDevice ? <ShieldCheck size={14} aria-hidden="true" className="mr-1 inline align-text-bottom" /> : null}
            {value === 'browser' || inheritsBrowser ? (
              <Radio size={14} aria-hidden="true" className="mr-1 inline align-text-bottom" />
            ) : null}
            {activeEngineNote(inheritsBrowser ? 'browser' : value, defaults, computer)}
          </p>
        </div>
      </SettingRow>
      <SettingRow name="Language" hint={LANGUAGE_HINT} explanation={LANGUAGE_EXPLANATION}>
        <SelectBox
          className="fy-vs-wide min-h-[44px]"
          id="stt-language"
          label="Language"
          onChange={choice => onLanguage(choice === DEVICE_LANGUAGE ? null : choice)}
          options={[
            { value: DEVICE_LANGUAGE, label: 'This device’s language' },
            ...TINY_LANGUAGES.map(code => ({
              value: code,
              label: `${languageName(code)}${MEASURED_LANGUAGES.includes(code) ? '' : ' (not measured)'}`,
            })),
          ]}
          value={language ?? DEVICE_LANGUAGE}
        />
      </SettingRow>
      <SettingRow
        name="Try it"
        hint="Say a sentence and see what it hears"
        explanation={TRIAL_EXPLANATION}
        wide
        control={() =>
          trialEngine === 'browser' ? (
            browserSupport.available ? (
              <EngineTrialControl
                name={BROWSER_ENGINE_LABEL}
                open={options => new BrowserRecognitionSession(browserProvider, options)}
                clock={clock}
              />
            ) : (
              <span className="fy-vs-note" data-tone="warn">
                {browserSupport.reason}
              </span>
            )
          ) : tooLittleMemory ? (
            <span className="fy-vs-note">{NO_ENGINE_FITS}</span>
          ) : trialVoice === null ? (
            <span className="fy-vs-note">Install an engine to try it.</span>
          ) : (
            <TryOnDevice voice={trialVoice} clock={clock} />
          )
        }
      />
      <SettingRow
        name="Downloaded engines"
        hint="Remove one to free its space"
        wide
        explanation="Each engine is kept in this browser. Removing one deletes its download; you can install it again from its tile."
      >
        <ul className="fy-vs-body fy-vs-downloads m-0 list-none" aria-label="Downloaded engines">
          {models.map(model => {
            const voice = voiceFor(model);
            return voice === null ? null : <DownloadedModel key={model.id} voice={voice} />;
          })}
        </ul>
      </SettingRow>
    </SettingGroup>
  );
}
