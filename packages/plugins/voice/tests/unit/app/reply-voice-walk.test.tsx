import { afterEach, describe, expect, test } from 'bun:test';
import { ReplyVoiceSourceRow, useReplyVoiceSource } from '../../../app/features/settings/elevenlabs-voice.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { apiClientOver, daemonConnection } from '../../../app/shell-voice.ts';
import { ELEVENLABS_HELD_CHANGE } from '../../../contract/index.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * A small random walk over the reply voice row (the real hook, the real client and the real route list; the machine behind it keeps the
 * hold rule). After EVERY step two things hold: the phone's own voice is never left while ElevenLabs is what the machine uses unless the
 * person said yes to the cost, and nothing is called "on" or "in use" while the file waits. Fixed seeds, so a failure repeats.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const KOKORO = 'replyVoice:\n  provider: kokoro\n';
const ELEVEN = 'replyVoice:\n  provider: elevenlabs\n';
const providerOf = (text: string): 'elevenlabs' | 'kokoro' =>
  text.includes('provider: elevenlabs') ? 'elevenlabs' : 'kokoro';

const random = (seed: number) => () => {
  seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
  return seed / 2 ** 32;
};

function machine(start: string) {
  const file = { text: start, held: [] as string[], etag: 1 };
  let inEffect = start;
  const listeners = new Set<(frame: unknown) => void>();
  const frame = () => {
    for (const listener of listeners)
      listener({ plugin: 'voice', path: 'voice.yaml', state: 'valid', etag: `e${String(file.etag)}` });
  };
  const pluginClient = {
    subscribe: (_event: unknown, listener: (frame: unknown) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    call: async (route: string, init?: { body?: { text?: string } }) => {
      if (route === 'GET /v1/config/file')
        return {
          path: 'voice.yaml',
          exists: true,
          text: file.text,
          etag: `e${String(file.etag)}`,
          ...(file.held.length > 0 ? { state: 'pending' } : {}),
        };
      if (route === 'PUT /v1/config/file') {
        const text = init?.body?.text ?? '';
        file.etag += 1;
        file.text = text;
        const loosens = [
          ...(providerOf(text) === 'elevenlabs' && providerOf(inEffect) !== 'elevenlabs'
            ? [ELEVENLABS_HELD_CHANGE]
            : []),
          ...file.held.filter(held => held !== ELEVENLABS_HELD_CHANGE),
        ];
        if (loosens.length > 0) {
          file.held = loosens;
          return { outcome: 'pending', pending: { changes: loosens } };
        }
        file.held = [];
        inEffect = text;
        return { outcome: 'applied' };
      }
      if (route === 'GET /v1/voice/reply-voice/elevenlabs')
        return { usage: { day: '2026-12-22', usedChars: 0, dailyChars: 20_000 }, keySet: false, model: 'm' };
      throw new Error(`not in this fake: ${route}`);
    },
  };
  return {
    client: apiClientOver(pluginClient as never),
    file,
    effective: () => providerOf(inEffect),
    /** Somebody else's edit waits in the same file. */
    otherEdit: () => {
      if (file.held.length === 0) {
        file.held = ['conversation messages may now go out'];
        file.etag += 1;
        frame();
      }
    },
    confirm: () => {
      inEffect = file.text;
      file.held = [];
      file.etag += 1;
      frame();
    },
    discard: () => {
      file.text = inEffect;
      file.held = [];
      file.etag += 1;
      frame();
    },
  };
}

function Walk({ client, store }: { readonly client: never; readonly store: LiveVoiceSettingsStore }) {
  const state = useReplyVoiceSource(client);
  return (
    <LiveVoiceSettingsProvider store={store}>
      <ReplyVoiceSourceRow
        state={state}
        machine="desk"
        connection={daemonConnection({ daemonId: 'd', baseUrl: 'https://d.invalid', deviceId: 'x' })}
        speechReady={false}
      />
    </LiveVoiceSettingsProvider>
  );
}

const settle = async () => {
  for (let step = 0; step < 6; step += 1) await interact(() => Promise.resolve());
};
const radio = (label: string): HTMLInputElement | undefined =>
  Array.from(mounted?.container.querySelectorAll('input[type="radio"]') ?? []).find(input =>
    input.closest('label')?.textContent?.includes(label),
  ) as HTMLInputElement | undefined;
const click = async (element: Element | null | undefined) => {
  if (element === null || element === undefined) return;
  await interact(() => (element as HTMLElement).click());
  await settle();
};

describe('a random walk over the reply voice row', () => {
  for (const seed of Array.from({ length: 24 }, (_, index) => index * 7 + 1)) {
    test(`seed ${String(seed)}: the phone voice is never left for paid ElevenLabs without a yes, and nothing that waits is called on`, async () => {
      const next = random(seed);
      const world = machine(next() < 0.5 ? ELEVEN : KOKORO);
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: true });
      let saidYes = false;
      mounted = await mount(<Walk client={world.client as never} store={store} />);
      await settle();
      const steps = ['phone', 'machine', 'eleven', 'yes', 'no', 'other', 'confirm', 'discard'] as const;
      for (let count = 0; count < 30; count += 1) {
        const step = steps[Math.floor(next() * steps.length)] ?? 'phone';
        if (step === 'phone') await click(radio("Phone's own voice"));
        if (step === 'machine') await click(radio('On this machine'));
        if (step === 'eleven') await click(radio('ElevenLabs'));
        if (step === 'yes') {
          const yes = mounted.container.querySelector('[data-voice-eleven-yes]');
          if (yes !== null) saidYes = true;
          await click(yes);
        }
        if (step === 'no') await click(mounted.container.querySelector('[data-voice-eleven-no]'));
        if (step === 'other') world.otherEdit();
        if (step === 'confirm') world.confirm();
        if (step === 'discard') world.discard();
        await settle();
        const label = `seed ${String(seed)} step ${String(count)} (${step})`;
        // 1. the phone's own voice was left while ElevenLabs is what the machine uses: only after a yes to the cost
        if (!store.get().replyOnPhone && world.effective() === 'elevenlabs')
          expect({ label, saidYes }).toEqual({ label, saidYes: true });
        // 2. while the file waits, nothing on this form is called on or in use
        if (world.file.held.length > 0 && !store.get().replyOnPhone) {
          const text = mounted.container.textContent ?? '';
          expect({ label, waits: text.includes('Waiting for you') }).toEqual({ label, waits: true });
        }
      }
    });
  }
});
