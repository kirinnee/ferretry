import { describe, expect, it } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { encodeDownlinkUnit, type StreamSnapshot } from '../../../contract/index.ts';
import {
  type DictationDraftResult,
  type DictationHandle,
  type UseDictationOptions,
  useDictation,
} from '../../../app/hooks/use-dictation.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import type { MicSource, MicUnit } from '../../../app/lib/stream/voice-stream.ts';
import { MachineVoice } from '../../../app/lib/stt/machine-voice.ts';
import type { OnDeviceVoices } from '../../../app/lib/stt/on-device-voices.ts';
import { DEFAULT_STT_SETTINGS, type SttSettings } from '../../../app/lib/stt/stt-settings.ts';
import { COLD_LINK_CLASS, micUnit } from '../../support/app/stream-wire.ts';
import { fakeRecognitionProvider } from '../../support/app/browser-recognition.ts';
import { interact, mount } from '../../support/app/dom.ts';

/** V-6a: a device with no engine that fits dictates through its machine, says so, and lands the text in the review box. */
const daemon = daemonConnection({
  daemonId: 'daemon-a',
  baseUrl: 'http://127.0.0.1:1',
  deviceId: 'token-a',
  daemonName: 'Studio',
});

const settingsWith = (patch: Partial<SttSettings> = {}): SttSettings => ({ ...DEFAULT_STT_SETTINGS, ...patch });

const NONCE = 'aaaaaaaaaaaaaaaa';
const unit = (patch: Partial<StreamSnapshot>): Uint8Array =>
  encodeDownlinkUnit(COLD_LINK_CLASS, { v: 2, state: 'listening', nonce: NONCE, turn: 0, ...patch });

/** The paired machine: counts the sockets opened, and speaks when told. */
function fakeMachine() {
  let listeners: PluginSocketListeners | undefined;
  let opened = 0;
  let micOn: ((unit: MicUnit) => void) | undefined;
  const socket: PluginSocket = { send: () => undefined, close: () => undefined };
  const mic: MicSource = {
    start: async onUnit => {
      micOn = onUnit;
    },
    stop: () => undefined,
    setMuted: () => undefined,
  };
  const voice = new MachineVoice({
    machine: 'Studio',
    createMic: () => mic,
    client: {
      socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
        opened += 1;
        listeners = given;
        return socket;
      },
    },
  });
  return {
    voice,
    opened: () => opened,
    open: async () => {
      listeners?.onOpen?.();
      await Promise.resolve();
      await Promise.resolve();
    },
    tick: () => micOn?.(micUnit(40)),
    says: (patch: Partial<StreamSnapshot>) => listeners?.onFrame(unit(patch)),
  };
}

const harness = async (initial: Partial<UseDictationOptions>) => {
  const drafts: DictationDraftResult[] = [];
  const latest: { handle: DictationHandle | null } = { handle: null };
  function Probe(props: UseDictationOptions) {
    latest.handle = useDictation(props);
    return <span data-phase={latest.handle.phase} />;
  }
  const view = await mount(
    <Probe
      daemon={daemon}
      draft=""
      settings={settingsWith()}
      onDraft={result => drafts.push(result)}
      recognition={fakeRecognitionProvider()}
      deviceMemoryGb={null}
      {...initial}
    />,
  );
  return {
    handle: () => latest.handle as DictationHandle,
    drafts,
    unmount: () => view.unmount(),
  };
};

/** An on-device engine this browser CAN run (installed or not): the hook only reads its support. */
const fittingVoice = {
  support: { available: true },
  createSession: () => ({ start() {}, finish: async () => '', cancel() {} }),
};
const fittingVoices = { list: () => [fittingVoice], get: () => fittingVoice } as unknown as OnDeviceVoices;

describe('dictating on the machine when no engine fits (V-6a)', () => {
  it('names the machine, opens its stream on start, and lands the final words in the review box', async () => {
    const machine = fakeMachine();
    const view = await harness({ machine: machine.voice, voices: null });
    expect(view.handle().supported).toBe(true);
    expect(view.handle().dictatingOn).toBe('Dictating on Studio');
    expect(machine.opened()).toBe(0);

    await interact(() => view.handle().start());
    expect(machine.opened()).toBe(1);
    await interact(() => machine.open());
    expect(view.handle().phase).toBe('recording');
    await interact(() =>
      machine.says({
        state: 'hearing',
        turn: 1,
        words: { turn: 1, rev: 0, offset: 0, total: 12, text: 'please check', final: false },
      }),
    );
    expect(view.handle().liveText).toBe('please check');

    await interact(() => view.handle().stop());
    await interact(async () => {
      machine.tick();
      machine.says({
        state: 'working',
        turn: 1,
        words: { turn: 1, rev: 1, offset: 0, total: 22, text: 'please check the build', final: true },
      });
      await Promise.resolve();
    });
    expect(view.handle().phase).toBe('review');
    expect(view.handle().review?.cleaned).toBe('please check the build');
    // The ONLY way out is Insert, as for every engine.
    expect(view.drafts).toEqual([]);
    await interact(() => view.handle().insert('please check the build'));
    expect(view.drafts.map(draft => draft.text)).toEqual(['please check the build']);
    await view.unmount();
  });

  it('a device with an engine that fits never uses the machine, installed or not', async () => {
    const machine = fakeMachine();
    const view = await harness({
      machine: machine.voice,
      voices: fittingVoices,
      settings: settingsWith({ engine: 'parakeet-tdt-110m' }),
    });
    expect(view.handle().dictatingOn).toBeNull();
    await interact(() => view.handle().start());
    expect(machine.opened()).toBe(0);
    await view.unmount();
  });

  it('a person who picked browser voice is never moved to the machine', async () => {
    const machine = fakeMachine();
    const view = await harness({
      machine: machine.voice,
      voices: null,
      settings: settingsWith({ engine: 'browser' }),
    });
    expect(view.handle().dictatingOn).toBeNull();
    await interact(() => view.handle().start());
    expect(machine.opened()).toBe(0);
    await view.unmount();
  });

  it('a device that cannot reach a machine says what it always did: nothing chosen', async () => {
    const view = await harness({ machine: null, voices: null });
    expect(view.handle().dictatingOn).toBeNull();
    await interact(() => view.handle().start());
    expect(view.handle().error?.code).toBe('engine-not-chosen');
    await view.unmount();
  });

  it('a device too small for even the lightest engine uses the machine', async () => {
    const machine = fakeMachine();
    const view = await harness({
      machine: machine.voice,
      voices: fittingVoices,
      deviceMemoryGb: 0.5,
      settings: settingsWith({ engine: 'parakeet-tdt-110m' }),
    });
    expect(view.handle().dictatingOn).toBe('Dictating on Studio');
    await view.unmount();
  });
});
