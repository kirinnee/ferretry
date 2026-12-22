/**
 * The two first-run Voice pages over fake data, drawn the way the setup flow draws a page: inside the shared
 * `StepPageFrame`, with a host whose `commit` the footer's Next runs (contract rule 8). No daemon, no network, no real model,
 * no microphone: every voice is a fake whose install state this file sets, the settings store is a local object and the
 * speed-up key vault is the REAL `DeviceSpeedupKeys` over an in-memory record map (so a sealed key really is sealed).
 * What reached the "device" is recorded on `window.__fake` (never a key's text).
 *
 *   ?view=voice|speedups
 *   ?saved=none|browser|off|parakeet|google   what this device already holds for the Voice page (none: nothing chosen yet)
 *   ?save=fail                the first commit is refused (the writer throws)
 *   ?save=denied              storage denies every write: like the real store, the change applies for this tab and
 *                             `persisted` reads false afterwards
 *   ?save=denied-once         storage denies the first write only
 *   ?phone=1                  the device is a phone (the short list's first card follows the device class)
 *   ?machine=1                voice mode's setup under the audio test, over the fake machine of fake-machine.ts (its own queries)
 *   ?theme=<family>-<mode>
 */
import { StepPageFrame } from '@ferretry/app';
import type { StepAct } from '@ferretry/kernel/contract';
import { LiveVoiceSettingsProvider } from '../../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../../app/lib/voice-chat/live-settings.ts';
import { MachineVoiceStep } from '../../../../app/features/onboarding/machine-voice-step.tsx';
import {
  MIC_DENIED_MESSAGE,
  MIC_INSECURE_MESSAGE,
  MIC_MISSING_MESSAGE,
  type MicPort,
} from '../../../../app/features/onboarding/mic-permission.ts';
import { ReadAloudProvider } from '../../../../app/hooks/use-read-aloud.ts';
import { BrowserRecognitionError } from '../../../../app/lib/stt/browser-recognition.ts';
import type { SpeakerPort } from '../../../../app/lib/voice-chat/ports.ts';
import { createReadAloud } from '../../../../app/lib/voice-chat/read-aloud.ts';
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { StepHost } from '@ferretry/kernel/contract';
import { SpeedupsStep } from '../../../../app/features/onboarding/speedups-step.tsx';
import { VoiceStep } from '../../../../app/features/onboarding/voice-step.tsx';
import type { DeviceClass } from '../../../../app/lib/stt/engine-defaults.ts';
import { modelDownloadBytes, ON_DEVICE_MODELS } from '../../../../app/lib/stt/model-catalog.ts';
import type { ModelInstaller, ModelInstallOptions, ModelStoreStatus } from '../../../../app/lib/stt/model-store.ts';
import {
  OnDeviceVoice,
  type OnDeviceSession,
  type OnDeviceSessionOptions,
} from '../../../../app/lib/stt/on-device-voice.ts';
import { OnDeviceVoices } from '../../../../app/lib/stt/on-device-voices.ts';
import { DeviceSpeedupKeys, type SpeedupKeyRecords } from '../../../../app/lib/stt/speedup-keys.ts';
import { VoiceModeSetup } from '../../../../app/features/onboarding/voice-mode-setup.tsx';
import { daemonConnection } from '../../../../app/shell-voice.ts';
import { machine } from './fake-machine.ts';
import { DEFAULT_STT_SETTINGS, type SttSettings, type SttSettingsPatch } from '../../../../app/lib/stt/stt-settings.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'voice';
const saved = params.get('saved') ?? 'none';
let refuse = params.get('save') === 'fail';
const deny = params.get('save') === 'denied' ? Number.POSITIVE_INFINITY : params.get('save') === 'denied-once' ? 1 : 0;
let writeCount = 0;
let kept = true;
const deviceClass: DeviceClass = params.get('phone') === '1' ? 'phone' : 'computer';

interface Fake {
  /** Every patch the page asked the device settings to save. */
  writes: SttSettingsPatch[];
  commits: number;
  done: number;
  skipped: string[];
  busy: (string | null)[];
  /** Writes of a sealed key into the in-memory vault (the slot name and the byte length, never the key). */
  keyPuts: { slot: string; sealed: boolean }[];
  advanced: boolean;
  /** The audio test: permission prompts asked, sessions opened, and the lines the speaker was given. */
  micRequests: number;
  sessions: number;
  spoken: string[];
}
// ?machine=1 draws the step with Voice mode's setup under the audio test, over a fake machine (see fake-machine.ts for its queries).
const machineOn = params.get('machine') === '1';
const studio = machineOn ? machine(params) : null;
const fake: Fake = {
  writes: [],
  commits: 0,
  done: 0,
  skipped: [],
  busy: [],
  keyPuts: [],
  advanced: false,
  micRequests: 0,
  sessions: 0,
  spoken: [],
};
(window as unknown as { __fake: Fake }).__fake = fake;
if (studio !== null) (window as unknown as { __machine: unknown }).__machine = studio.fake;

class FakeStore implements ModelInstaller {
  readonly totalBytes: number;
  readonly #state: ModelStoreStatus;
  constructor(totalBytes: number, state: ModelStoreStatus) {
    this.totalBytes = totalBytes;
    this.#state = state;
  }
  status(): Promise<ModelStoreStatus> {
    return Promise.resolve(this.#state);
  }
  install(options: ModelInstallOptions = {}): Promise<void> {
    options.onProgress?.({ label: 'Encoder', downloadedBytes: this.totalBytes * 0.42, totalBytes: this.totalBytes });
    return new Promise(() => undefined);
  }
  remove(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * The audio test's fakes (O8 item 8), set by query: no microphone, no model, no speaker; only the shape of each answer.
 *   ?mic=prompt|prompt-denies|granted|denied|insecure|missing   what the browser holds / answers (default: granted)
 *   ?take=ok|silent|fail      what a recorded line comes back as (default: ok, "Move the deploy to Friday.")
 *   ?speech=ok|none|fail|unavailable   the read-aloud voice (default: ok)
 *   ?saved=parakeet          the saved engine is the installed Parakeet 110M, so a line can be recorded with it
 */
const micMode = params.get('mic') ?? 'granted';
const takeMode = params.get('take') ?? 'ok';
const speechMode = params.get('speech') ?? 'ok';
const SAID = 'Move the deploy to Friday.';
const fakeSession = (options: OnDeviceSessionOptions): OnDeviceSession => {
  fake.sessions += 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    start: () => {
      setTimeout(() => {
        options.onStart();
        if (takeMode === 'ok') timer = setTimeout(() => options.onTranscript('Move the deploy'), 700);
      }, 120);
    },
    finish: () =>
      new Promise<string>((resolve, reject) =>
        setTimeout(
          () =>
            takeMode === 'fail'
              ? reject(new BrowserRecognitionError('no-microphone', 'This browser could not open a microphone.'))
              : resolve(takeMode === 'silent' ? '' : SAID),
          500,
        ),
      ),
    cancel: () => clearTimeout(timer),
  };
};
const fakeMic: MicPort = {
  state: () =>
    Promise.resolve(
      micMode === 'granted'
        ? { kind: 'granted' }
        : micMode === 'denied'
          ? { kind: 'denied', message: MIC_DENIED_MESSAGE }
          : micMode === 'insecure'
            ? { kind: 'unavailable', message: MIC_INSECURE_MESSAGE, retry: false }
            : micMode === 'missing'
              ? { kind: 'unavailable', message: MIC_MISSING_MESSAGE, retry: true }
              : { kind: 'prompt' },
    ),
  request: () => {
    fake.micRequests += 1;
    return Promise.resolve(
      micMode === 'prompt'
        ? { kind: 'granted' }
        : micMode === 'prompt-denies'
          ? { kind: 'denied', message: MIC_DENIED_MESSAGE }
          : { kind: 'prompt' },
    );
  },
};
const speaker: SpeakerPort = {
  supported: speechMode !== 'none',
  voices: () =>
    speechMode === 'unavailable'
      ? []
      : [{ id: 'fake-voice', name: 'Fake voice', lang: 'en-US', local: true, isDefault: true }],
  unlock: () => undefined,
  speak: (request, onEvent) => {
    fake.spoken.push(...request.segments);
    if (speechMode === 'fail') return onEvent({ type: 'error', reason: 'failed' });
    onEvent({ type: 'segment', index: 0 });
    if (speechMode !== 'hold') setTimeout(() => onEvent({ type: 'end' }), 2500);
  },
  stop: () => undefined,
};
// `?speech=hold` is the "playing" shot: the reading never ends by itself.
const readAloud = createReadAloud({ speaker, language: () => 'en-US' });

const voices = new OnDeviceVoices(
  ON_DEVICE_MODELS.map(model => {
    const bytes = modelDownloadBytes(model);
    const installed = model.id === 'parakeet-tdt-110m';
    const status: ModelStoreStatus = installed
      ? { state: 'installed', version: 'fake', bytes, installedAt: '2026-10-22T00:00:00.000Z' }
      : { state: 'absent' };
    return new OnDeviceVoice({
      model,
      support: { available: true },
      store: new FakeStore(bytes, status),
      openSession: options => fakeSession(options),
    });
  }),
);
await voices.refresh();

const initial: SttSettings =
  saved === 'browser'
    ? { ...DEFAULT_STT_SETTINGS, engine: 'browser' }
    : saved === 'off'
      ? { ...DEFAULT_STT_SETTINGS, enabled: false, engine: 'browser' }
      : view === 'speedups' || saved === 'google'
        ? { ...DEFAULT_STT_SETTINGS, engine: 'google-audio-transcriber' }
        : saved === 'parakeet'
          ? { ...DEFAULT_STT_SETTINGS, engine: 'parakeet-tdt-110m' }
          : DEFAULT_STT_SETTINGS;

const memory = new Map<string, unknown>();
const records: SpeedupKeyRecords = {
  get: slot => Promise.resolve(memory.get(slot)),
  put: (slot, value) => {
    fake.keyPuts.push({ slot, sealed: !(typeof value === 'string') });
    memory.set(slot, value);
    return Promise.resolve();
  },
  delete: slot => {
    memory.delete(slot);
    return Promise.resolve();
  },
};
const keys = new DeviceSpeedupKeys(records, globalThis.crypto.subtle, () => {
  throw new Error('no network in a shot');
});

/** `?view=machine`: New machine setup's voice step (a daemon step) in the frame, its Done and Skip drawn where the shell draws them. */
function MachineHost() {
  const [act, setAct] = useState<StepAct | null>(null);
  const [left, setLeft] = useState<'done' | 'skipped' | null>(null);
  const host = useRef<StepHost | null>(null);
  const committed = useRef<(() => Promise<void>) | null>(null);
  host.current ??= {
    phase: 'daemon',
    appliesTo: [],
    segment: {},
    remember: () => undefined,
    ready: () => undefined,
    // The real host's moves (setup-flow `use-setup-flow.ts`): `skip` records `skipped` and leaves the page, `next` records `done` and
    // leaves it, and `done` only records an answer and stays.
    skip: () => setLeft('skipped'),
    notNeeded: () => undefined,
    commit: save => {
      committed.current = save;
    },
    done: () => undefined,
    busy: () => undefined,
    next: () => setLeft('done'),
    back: () => undefined,
    act: next => setAct(next),
  };
  if (left !== null) return <main data-next-page={left}>The next page</main>;
  return (
    <div style={{ height: '100vh', overflow: 'auto' }}>
      <StepPageFrame
        title="Install speech now?"
        back={{ onClick: () => undefined }}
        next={{
          label: act?.label ?? 'Next',
          // The footer's Next runs what the page registered (contract rule 8), then goes on.
          onClick:
            act?.onClick ??
            (() => {
              void Promise.resolve(committed.current?.()).then(() => setLeft('done'));
            }),
        }}
        {...(act?.quiet === undefined ? {} : { quiet: act.quiet })}
      >
        <div className="fy-sf-slot" data-flow-slot="">
          <MachineVoiceStep
            connection={daemonConnection({ daemonId: 'a', baseUrl: 'https://a.example.test', deviceId: 'd' })}
            step={host.current}
            {...(studio === null ? {} : { createClient: studio.createClient })}
          />
        </div>
      </StepPageFrame>
    </div>
  );
}

function Host() {
  const save = useRef<(() => Promise<void>) | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState(false);
  const [settings, setSettings] = useState<SttSettings>(initial);
  const hostRef = useRef<StepHost | null>(null);
  hostRef.current ??= {
    phase: 'client',
    appliesTo: [],
    segment: {},
    remember: () => undefined,
    ready: () => setReady(true),
    skip: why => void fake.skipped.push(why),
    notNeeded: () => undefined,
    commit: next => {
      save.current = next;
      fake.commits += 1;
    },
    done: () => {
      fake.done += 1;
    },
    busy: label => void fake.busy.push(label),
    next: () => undefined,
    back: () => undefined,
  };
  const press = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    new Promise<void>(resolve => resolve(save.current === null ? undefined : save.current()))
      .then(
        () => {
          fake.advanced = true;
          setMoved(true);
        },
        (cause: unknown) => setError(cause instanceof Error ? cause.message : 'That could not be saved.'),
      )
      .finally(() => setBusy(false));
  };
  if (moved) return <main data-next-page="">The next page</main>;
  return (
    <div style={{ height: '100vh', overflow: 'auto' }}>
      <StepPageFrame
        title={view === 'speedups' ? 'Speed-ups' : 'Voice'}
        back={{ onClick: () => undefined }}
        next={{ label: 'Next', disabled: !ready, busy, onClick: press }}
        {...(error === null
          ? {}
          : {
              note: (
                <p role="alert" data-flow-commit-error="">
                  {error}
                </p>
              ),
            })}
      >
        <div className="fy-sf-slot" data-flow-slot="">
          {view === 'speedups' ? (
            <SpeedupsStep settings={settings} step={hostRef.current} keys={keys} />
          ) : (
            <VoiceStep
              settings={settings}
              update={patch => {
                if (refuse) {
                  refuse = false;
                  throw new Error('This device refused the write.');
                }
                fake.writes.push(patch);
                writeCount += 1;
                kept = writeCount > deny;
                setSettings(previous => ({ ...previous, ...patch }));
              }}
              persisted={() => kept}
              voices={voices}
              browserSupport={{ available: true, availability: 'available', implementation: 'standard' }}
              deviceClass={deviceClass}
              step={hostRef.current}
              mic={fakeMic}
              voiceMode={
                studio === null ? undefined : (
                  <VoiceModeSetup
                    connection={daemonConnection({ daemonId: 'a', baseUrl: 'https://a.example.test', deviceId: 'd' })}
                    createClient={studio.createClient}
                    talk={studio.talk}
                    hear={studio.hear}
                  />
                )
              }
            />
          )}
        </div>
      </StepPageFrame>
    </div>
  );
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <ReadAloudProvider controller={readAloud}>
      {view === 'machine' ? (
        // This device's voice settings, kept in this page's own storage as the app keeps them (the phone's own reply voice).
        <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(window.localStorage)}>
          <MachineHost />
        </LiveVoiceSettingsProvider>
      ) : (
        <Host />
      )}
    </ReadAloudProvider>,
  );
