import { afterEach, describe, expect, test } from 'bun:test';
import { ReplyVoiceRow, type ReplyVoiceState } from '../../../app/features/settings/reply-voice.tsx';
import { ReplyVoiceSourceRow, useReplyVoiceSource } from '../../../app/features/settings/elevenlabs-voice.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { apiClientOver, daemonConnection } from '../../../app/shell-voice.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * Which voice the row names is the machine's own answer, read again at every press: a frame that never arrived must not leave the
 * row naming the free voice while paid ElevenLabs reads, or the other way round. The machine here is hand-driven: its file and
 * the voice in effect change with no frame, reads fail on demand, and a status read can be held back.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

type Provider = 'elevenlabs' | 'kokoro';
const textOf = (provider: Provider): string =>
  `replyVoice:\n  provider: ${provider}\n  elevenlabs:\n    voiceId: EXAVITQu4vr4xnSDxMaL\n    voiceName: Sarah\n`;

function machine(start: Provider) {
  const m = {
    file: textOf(start),
    inEffect: start as Provider,
    held: false,
    keySet: false,
    writes: [] as string[],
    failFile: 0,
    failStatus: 0,
    holdStatus: false,
    /** Every status read waits until `release`: a status that never answers. */
    hangStatus: false,
    held_: [] as (() => void)[],
    listeners: new Set<(frame: unknown) => void>(),
    /** Both change with no frame: the page is out of date. */
    silently(provider: Provider) {
      m.file = textOf(provider);
      m.inEffect = provider;
    },
    /** The kernel's frame: the page reads again. */
    frame() {
      for (const listener of m.listeners) listener({ plugin: 'voice', path: 'voice.yaml' });
    },
  };
  const pluginClient = {
    subscribe: (_event: unknown, listener: (frame: unknown) => void) => {
      m.listeners.add(listener);
      return () => void m.listeners.delete(listener);
    },
    call: async (route: string, init?: { body?: { text?: string } }) => {
      if (route === 'GET /v1/config/file') {
        if (m.failFile > 0) {
          m.failFile -= 1;
          throw new Error('file network down');
        }
        return {
          path: 'voice.yaml',
          exists: true,
          text: m.file,
          etag: 'e1',
          ...(m.held ? { state: 'pending' } : {}),
        };
      }
      if (route === 'PUT /v1/config/file') {
        const text = init?.body?.text ?? '';
        m.writes.push(text);
        m.file = text;
        m.inEffect = text.includes('provider: elevenlabs') ? 'elevenlabs' : 'kokoro';
        return { outcome: 'applied' };
      }
      if (route === 'GET /v1/voice/reply-voice/elevenlabs') {
        if (m.failStatus > 0) {
          m.failStatus -= 1;
          throw new Error('status network down');
        }
        const provider = m.inEffect;
        if (m.holdStatus || m.hangStatus) {
          m.holdStatus = false;
          await new Promise<void>(resolve => m.held_.push(resolve));
        }
        return {
          usage: { day: '2026-12-22', usedChars: 0, dailyChars: 20_000 },
          keySet: m.keySet,
          model: 'm',
          voiceId: 'EXAVITQu4vr4xnSDxMaL',
          provider,
        };
      }
      throw new Error(`not in this fake: ${route}`);
    },
  };
  return { m, client: apiClientOver(pluginClient as never) };
}

const release = (world: ReturnType<typeof machine>): void => {
  for (const one of world.m.held_.splice(0)) one();
};
const settle = async () => {
  for (let step = 0; step < 8; step += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};
const click = async (element: Element | null | undefined) => {
  if (element === null || element === undefined) return;
  await interact(() => (element as HTMLElement).click());
  await settle();
};
const radio = (label: string): HTMLInputElement | undefined =>
  Array.from(mounted?.container.querySelectorAll('input[type="radio"]') ?? []).find(input =>
    input.closest('label')?.textContent?.includes(label),
  ) as HTMLInputElement | undefined;
const shown = (): string | null =>
  mounted?.container.querySelector('[data-voice-reply-source]')?.getAttribute('data-voice-reply-source') ?? null;
const retry = (): Element | null => mounted?.container.querySelector('[data-voice-reply-retry]') ?? null;
const readProblem = (): string =>
  mounted?.container.querySelector('[data-voice-reply-read-problem]')?.textContent ?? '';

const replyView: ReplyVoiceState = {
  view: {
    state: 'ready',
    machine: 'workbox',
    label: 'Kokoro 82M',
    sizeBytes: 1,
    doneBytes: 1,
    loaded: false,
  },
  busy: false,
  error: null,
  install: () => undefined,
  remove: () => undefined,
  cancel: () => undefined,
  lost: false,
  recheck: () => undefined,
};

/** The page as Settings › Voice wires it: the source row, and the reply voice row below it that follows what the machine said. */
function Page({ client, speechReady = false }: { readonly client: never; readonly speechReady?: boolean }) {
  const source = useReplyVoiceSource(client);
  return (
    <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
      <ReplyVoiceRow state={replyView} speechReady={speechReady} provider={source.lastInEffect ?? 'kokoro'} />
      <ReplyVoiceSourceRow
        state={source}
        machine="workbox"
        connection={daemonConnection({ daemonId: 'd', baseUrl: 'https://d.invalid', deviceId: 'x' })}
        speechReady={speechReady}
      />
    </LiveVoiceSettingsProvider>
  );
}
const open = async (world: ReturnType<typeof machine>, speechReady = false) => {
  mounted = await mount(<Page client={world.client as never} speechReady={speechReady} />);
  await settle();
};

describe('the row names the voice the machine said at the press, also after a frame that never came', () => {
  test('vie A1: the page shows the free voice, ElevenLabs came into effect unseen: yes writes nothing and the row names ElevenLabs', async () => {
    const world = machine('kokoro');
    await open(world);
    expect(shown()).toBe('kokoro');
    world.m.silently('elevenlabs');
    await click(radio('ElevenLabs'));
    await click(mounted?.container.querySelector('[data-voice-eleven-yes]'));
    expect(world.m.writes).toEqual([]);
    expect(shown()).toBe('elevenlabs');
  });

  test('vie A2: the page shows ElevenLabs, the machine is back on the free voice: a press on "On this machine" names it', async () => {
    const world = machine('elevenlabs');
    await open(world);
    expect(shown()).toBe('elevenlabs');
    world.m.silently('kokoro');
    await click(radio('On this machine'));
    expect(shown()).toBe('kokoro');
    expect(world.m.writes).toEqual([]);
    expect(mounted?.container.textContent).not.toContain('ElevenLabs reads the replies now');
  });

  test('vie A3: both reads fail on opening; "Try again" reads both and the row names the voice', async () => {
    const world = machine('elevenlabs');
    world.m.failFile = 1;
    world.m.failStatus = 1;
    await open(world);
    expect(shown()).toBe('unknown');
    expect(retry()).not.toBeNull();
    await click(retry());
    expect(shown()).toBe('elevenlabs');
    expect(retry()).toBeNull();
  });

  test('vie A4: only the status read fails on opening: it says why, offers "Try again", and that reads both', async () => {
    const world = machine('kokoro');
    world.m.failStatus = 1;
    await open(world);
    expect(shown()).toBe('unknown');
    expect(readProblem()).toContain('status network down');
    expect(retry()).not.toBeNull();
    await click(retry());
    expect(shown()).toBe('kokoro');
    expect(retry()).toBeNull();
    expect(readProblem()).toBe('');
  });

  test('while the status read of a press is out nothing is named: "Checking…" (a press that finds the file already right shows it best)', async () => {
    const world = machine('elevenlabs');
    await open(world);
    // The machine went back to the free voice and the page was not told: the press finds the file already right and writes nothing.
    world.m.silently('kokoro');
    world.m.holdStatus = true;
    await click(radio('On this machine'));
    expect(world.m.writes).toEqual([]);
    expect(shown()).toBe('unknown');
    expect(mounted?.container.querySelector('[data-voice-reply-checking]')).not.toBeNull();
    await interact(() => release(world));
    await settle();
    expect(shown()).toBe('kokoro');
  });
});

describe('a status that never answers holds no press', () => {
  test('the press on "On this machine" that LEAVES the paid voice writes at once, whatever the status read does', async () => {
    const world = machine('elevenlabs');
    await open(world);
    world.m.hangStatus = true;
    await click(radio('On this machine'));
    expect(world.m.writes).toHaveLength(1);
    expect(world.m.writes[0]).not.toContain('provider: elevenlabs');
    expect(shown()).toBe('unknown');
    world.m.hangStatus = false;
    await interact(() => release(world));
    await settle();
    expect(shown()).toBe('kokoro');
  });

  test('the yes of the cost question writes at once too', async () => {
    const world = machine('kokoro');
    await open(world);
    world.m.hangStatus = true;
    await click(radio('ElevenLabs'));
    await click(mounted?.container.querySelector('[data-voice-eleven-yes]'));
    expect(world.m.writes).toHaveLength(1);
    expect(world.m.writes[0]).toContain('provider: elevenlabs');
    world.m.hangStatus = false;
    await interact(() => release(world));
    await settle();
  });
});

describe('rules that had no test', () => {
  test('the newest status read wins, however late an older one answers', async () => {
    const world = machine('kokoro');
    world.m.holdStatus = true;
    await open(world);
    // The first read (on opening) is held, and will say the free voice. The machine then changes and a frame makes a newer read.
    expect(shown()).toBe('unknown');
    world.m.silently('elevenlabs');
    world.m.frame();
    await settle();
    expect(shown()).toBe('elevenlabs');
    await interact(() => release(world));
    await settle();
    expect(shown()).toBe('elevenlabs');
  });

  test('"ElevenLabs reads the replies now" is the machine\'s answer, never the file\'s text', async () => {
    // The file says ElevenLabs and waits; the free voice is in effect.
    const waiting = machine('kokoro');
    waiting.m.file = textOf('elevenlabs');
    waiting.m.held = true;
    await open(waiting, true);
    expect(mounted?.container.textContent).not.toContain('ElevenLabs reads the replies now');
    await mounted?.unmount();
    mounted = null;
    // The file says the free voice; ElevenLabs is in effect (the file moved and the page has not been told).
    const other = machine('elevenlabs');
    other.m.file = textOf('kokoro');
    await open(other, true);
    expect((mounted as Mounted | null)?.container.textContent).toContain('ElevenLabs reads the replies now');
  });

  test('the voice list and "Hear it" are off while something waits, and on when nothing does', async () => {
    const list = (): Element | null => mounted?.container.querySelector('[data-voice-eleven-load]') ?? null;
    const hear = (): Element | null => mounted?.container.querySelector('[data-voice-hear-it]') ?? null;
    const waiting = machine('elevenlabs');
    waiting.m.keySet = true;
    waiting.m.held = true;
    await open(waiting, true);
    expect(shown()).toBe('elevenlabs');
    expect(list()).toBeNull();
    expect(hear()).toBeNull();
    await mounted?.unmount();
    mounted = null;
    const calm = machine('elevenlabs');
    calm.m.keySet = true;
    await open(calm, true);
    expect(list()).not.toBeNull();
    expect(hear()).not.toBeNull();
  });
});
