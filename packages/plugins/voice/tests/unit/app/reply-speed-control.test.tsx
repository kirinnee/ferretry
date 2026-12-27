import { afterEach, describe, expect, test } from 'bun:test';
import type { StreamSnapshot } from '../../../contract/index.ts';
import {
  registerReplySpeed,
  ReplySpeedButton,
  replySpeedOf,
} from '../../../app/features/reply-speed/reply-speed-control.tsx';
import { nextSpeed, steppedSpeed } from '../../../app/features/reply-speed/speed-steps.ts';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { readReplySpeed } from '../../../app/lib/reply-speed-config.ts';
import type { VoiceStreamHandle } from '../../../app/lib/stream/voice-stream.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { SlotOutlet, voiceModeSlots } from '../../../app/lib/voice-mode/slots.tsx';
import type { VoicePluginClient } from '../../../app/shell-voice.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** The speed of the reply in a call: one press, one spoken word, and the line when the computer cannot keep up. */

let mounted: Mounted | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const off of undo.splice(0)) off();
});
const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 15)));

const memory = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};

/** A machine that keeps one voice.yaml and says what it keeps up with. */
function machine(file: string, options: { keepsUpTo?: number; refuse?: boolean; hold?: Promise<void> } = {}) {
  const state = { file, writes: 0 };
  const client = {
    call: async (route: string, input?: { body?: { text?: string } }) => {
      if (route === 'GET /v1/config/file') return { text: state.file, etag: `e${state.writes}` };
      if (route === 'GET /v1/voice/reply-voice')
        return {
          state: 'ready',
          machine: 'desk',
          label: 'voice',
          sizeBytes: 1,
          doneBytes: 1,
          loaded: true,
          ...(options.keepsUpTo === undefined ? {} : { keepsUpTo: options.keepsUpTo }),
        };
      if (options.refuse === true) throw new Error('The machine refused the change.');
      if (state.writes === 0) await options.hold;
      state.file = input?.body?.text ?? '';
      state.writes += 1;
      return { outcome: 'applied' };
    },
  } as unknown as VoicePluginClient;
  return { state, client };
}

/** The call as the page draws it: the button among the controls, and the banner that hears the stream. */
const open = async (client: VoicePluginClient, device = new LiveVoiceSettingsStore(memory())) => {
  let hear: (snapshot: StreamSnapshot) => void = () => undefined;
  const stream = {
    onSnapshot: (listener: typeof hear) => {
      hear = listener;
      return () => undefined;
    },
  } as unknown as VoiceStreamHandle;
  undo.push(registerReplySpeed());
  // Another suite of this process may have put its own listeners in the same place: only this one is drawn.
  const mine = voiceModeSlots.banner.entries().filter(entry => entry.id === 'reply-speed');
  mounted = await mount(
    <LiveVoiceSettingsProvider store={device}>
      <ReplySpeedButton client={client} />
      <SlotOutlet
        props={{ ferretId: 'f1', machine: 'desk', state: 'listening', stream, end: () => undefined, client }}
        registry={{ ...voiceModeSlots.banner, entries: () => mine }}
      />
    </LiveVoiceSettingsProvider>,
  );
  await settle();
  return {
    device,
    button: () => mounted?.container.querySelector<HTMLButtonElement>('[data-voice-mode-speed]') ?? null,
    note: () => mounted?.container.querySelector('[data-voice-speed-note]')?.textContent ?? null,
    say: async (turn: number, code: string) => {
      await interact(() => hear({ last: { turn, outcome: 'dropped', code } } as StreamSnapshot));
      await settle();
    },
  };
};

describe('the steps', () => {
  test('a press goes up to four times and then back to normal; words stop at the ends', () => {
    const seen = [1];
    for (let press = 0; press < 8; press += 1) seen.push(nextSpeed(seen.at(-1) ?? 1));
    expect(seen).toEqual([1, 1.2, 1.5, 2, 2.5, 3, 3.5, 4, 1]);
    expect(steppedSpeed(4, 'faster')).toBe(4);
    expect(steppedSpeed(0.8, 'slower')).toBe(0.8);
    expect(steppedSpeed(1.3, 'faster')).toBe(1.5);
    expect(steppedSpeed(1.3, 'slower')).toBe(1.2);
    expect(steppedSpeed(3, 'normal')).toBe(1);
  });
});

describe('the button in a call', () => {
  test('it says the speed, and one press saves the next one in the machine’s file', async () => {
    const m = machine('replyVoice:\n  speed: 1.5 # mine\n');
    const call = await open(m.client);
    expect(call.button()?.textContent).toBe('1.5×');
    expect(call.button()?.getAttribute('aria-label')).toBe('Reply speed 1.5×. Change to 2×');
    expect(call.button()?.className).toContain('min-h-[44px]');
    await interact(() => call.button()?.click());
    await settle();
    expect(call.button()?.textContent).toBe('2×');
    expect(readReplySpeed(m.state.file)).toBe(2);
    expect(call.note()).toBeNull();
  });

  test('presses while one is saved end in the last one', async () => {
    let release: () => void = () => undefined;
    const m = machine('', { hold: new Promise(resolve => (release = () => resolve())) });
    const call = await open(m.client);
    for (let press = 0; press < 3; press += 1) await interact(() => call.button()?.click());
    expect(call.button()?.textContent).toBe('2×');
    release();
    await settle();
    expect(readReplySpeed(m.state.file)).toBe(2);
    expect(m.state.writes).toBe(2);
    expect(call.button()?.textContent).toBe('2×');
  });

  test('a computer that cannot keep up says which speed it speaks at, for a while', async () => {
    const m = machine('replyVoice:\n  speed: 3\n', { keepsUpTo: 2.1 });
    const call = await open(m.client);
    await interact(() => call.button()?.click());
    await settle();
    expect(readReplySpeed(m.state.file)).toBe(3.5);
    expect(call.note()).toBe('desk keeps up to 2.1× without holes, so it speaks at that.');
    await interact(() => replySpeedOf(m.client).quiet());
    expect(call.note()).toBeNull();
  });

  test('a change that is refused says why, and the button says what holds', async () => {
    const m = machine('replyVoice:\n  speed: 1.2\n', { refuse: true });
    const call = await open(m.client);
    await interact(() => call.button()?.click());
    await settle();
    expect(call.note()).toContain('The machine refused the change.');
    expect(call.button()?.textContent).toBe('1.2×');
  });

  test('with ElevenLabs, or a file that cannot be read, there is no button', async () => {
    const call = await open(machine('replyVoice:\n  provider: elevenlabs\n').client);
    expect(call.button()).toBeNull();
    await mounted?.unmount();
    const other = await open(machine('replyVoice: [\n').client);
    expect(other.button()).toBeNull();
  });

  test('when this device reads the replies the press changes this device, not the machine', async () => {
    const device = new LiveVoiceSettingsStore(memory());
    device.update({ replyOnPhone: true, rate: 2 });
    const m = machine('');
    const call = await open(m.client, device);
    await interact(() => call.button()?.click());
    expect(device.get().rate).toBe(2.5);
    expect(m.state.writes).toBe(0);
  });
});

describe('the spoken words', () => {
  test('with a voice that has no speed here, the wish is answered in words', async () => {
    const m = machine('replyVoice:\n  provider: elevenlabs\n');
    const call = await open(m.client);
    await call.say(1, 'speed_faster');
    expect(call.note()).toBe('The speed of this voice cannot be changed here. Not sent to the ferret.');
    expect(m.state.writes).toBe(0);
  });

  test('each wish moves one step, once, however often its outcome is repeated', async () => {
    const m = machine('');
    const call = await open(m.client);
    await call.say(4, 'speed_faster');
    await call.say(4, 'speed_faster');
    expect(readReplySpeed(m.state.file)).toBe(1.2);
    expect(call.note()).toBe('Reply speed 1.2×. Not sent to the ferret.');
    await call.say(5, 'speed_faster');
    expect(readReplySpeed(m.state.file)).toBe(1.5);
    expect(call.note()).toBe('Reply speed 1.5×. Not sent to the ferret.');
    await call.say(6, 'speed_slower');
    expect(readReplySpeed(m.state.file)).toBe(1.2);
    await interact(() => replySpeedOf(m.client).quiet());
    await call.say(7, 'stop_word');
    expect(call.note()).toBeNull();
    expect(readReplySpeed(m.state.file)).toBe(1.2);
    await call.say(8, 'speed_normal');
    expect(readReplySpeed(m.state.file)).toBe(1);
  });

  test('whatever comes of it, the line also says that the words did not go to the ferret', async () => {
    const slow = await open(machine('replyVoice:\n  speed: 3\n', { keepsUpTo: 2.1 }).client);
    await slow.say(1, 'speed_faster');
    expect(slow.note()).toBe('desk keeps up to 2.1× without holes, so it speaks at that. Not sent to the ferret.');
    await mounted?.unmount();
    const refused = await open(machine('', { refuse: true }).client);
    await refused.say(1, 'speed_faster');
    expect(refused.note()).toMatch(/The machine refused the change\..* Not sent to the ferret\.$/u);
    await mounted?.unmount();
    const device = new LiveVoiceSettingsStore(memory());
    device.update({ replyOnPhone: true, rate: 2 });
    const m = machine('');
    const here = await open(m.client, device);
    await here.say(1, 'speed_faster');
    expect(device.get().rate).toBe(2.5);
    expect(here.note()).toBe('Reply speed 2.5×. Not sent to the ferret.');
    expect(m.state.writes).toBe(0);
  });
});
