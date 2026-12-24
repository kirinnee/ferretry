import { afterEach, describe, expect, test } from 'bun:test';
import { VoiceConfigSchema } from '../../../../../contract/index.ts';
import { readSendShortWords, withSendShortWords } from '../../../../../app/lib/short-words-config.ts';
import { ShortWordsRow } from '../../../../../app/features/settings/short-words-row.tsx';
import type { VoiceEngineClient } from '../../../../../app/features/settings/voice-engine-api.ts';
import { interact, type Mounted, mount } from '../../../../support/app/dom.ts';

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** A voice.yaml as the build before the switch left it: every key that build knew, and the owner's own comments. */
const BEFORE = `# yaml-language-server: $schema=.schema/voice.json
# mine
replyVoice:
  provider: elevenlabs
  elevenlabs:
    voiceId: abcdefghij0123456789
    voiceName: Ada
    model: eleven_flash_v2_5
    dailyChars: 20000
defaultEngine: parakeet
machineEngine: google-small
keywordSpotter: false
contextTerms: true
postProcessing:
  provider: groq # keep
  style: polish
  useConversation: true
  conversationMessages: 4
`;

describe('sendShortWords in voice.yaml', () => {
  test('a file from the build before is read whole, the switch off, and nothing in it changes', () => {
    const read = VoiceConfigSchema.parse(Bun.YAML.parse(BEFORE));
    expect(read).toMatchObject({
      sendShortWords: false,
      machineEngine: 'google-small',
      keywordSpotter: false,
      replyVoice: { provider: 'elevenlabs', elevenlabs: { voiceName: 'Ada', dailyChars: 20_000 } },
      postProcessing: { provider: 'groq', style: 'polish', conversationMessages: 4 },
    });
    expect(readSendShortWords(BEFORE)).toBe(false);
    expect(withSendShortWords(BEFORE, false)).toBe(BEFORE);
  });

  test('on adds one key and keeps the rest; off takes it away, so the build before can read the file again', () => {
    const on = withSendShortWords(BEFORE, true) ?? '';
    expect(readSendShortWords(on)).toBe(true);
    expect(on.split('\n').filter(line => !BEFORE.split('\n').includes(line))).toEqual(['sendShortWords: true']);
    expect(withSendShortWords(on, false)).not.toContain('sendShortWords');
    expect(readSendShortWords('')).toBe(false);
  });

  test('a file that does not check is not edited', () => {
    expect(withSendShortWords('sendShortWords: maybe\n', true)).toBeNull();
    expect(readSendShortWords(': : :')).toBeNull();
  });
});

/** A machine that keeps one voice.yaml. */
function machine(initial: string, options: { hold?: readonly string[]; refuse?: boolean } = {}) {
  const state = { file: initial, waiting: false, writes: 0 };
  const listeners = new Set<() => void>();
  const client = {
    request: async (path: string, schema: { parse: (value: unknown) => unknown }, init?: { body?: string }) => {
      if (path.startsWith('/v1/config/file?'))
        return schema.parse({
          text: state.file,
          etag: `e${state.writes}`,
          ...(state.waiting ? { state: 'pending' } : {}),
        });
      if (options.refuse === true) throw new Error('The machine refused the change.');
      state.file = (JSON.parse(init?.body ?? '{}') as { text: string }).text;
      state.writes += 1;
      if (options.hold === undefined) return schema.parse({ outcome: 'applied' });
      state.waiting = true;
      return schema.parse({ outcome: 'pending', pending: { changes: options.hold } });
    },
    onFileChanged: (_path: string, listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  } as unknown as VoiceEngineClient;
  const moved = (): void => {
    for (const listener of listeners) listener();
  };
  return { state, client, moved, watched: () => listeners.size };
}
const idle = async (): Promise<void> => {
  for (let step = 0; step < 6; step += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};
const theSwitch = () => mounted?.container.querySelector('[role="switch"]') as HTMLButtonElement;
const press = async (): Promise<void> => {
  await interact(() => theSwitch().click());
  await idle();
};

describe('Settings › Voice mode › Send short words too', () => {
  test('off until a person turns it on; the press is saved in the machine’s file, and off again removes it', async () => {
    const m = machine(BEFORE);
    mounted = await mount(<ShortWordsRow client={m.client} />);
    await idle();
    expect(mounted.container.textContent).toContain('Send short words too');
    expect(theSwitch().getAttribute('aria-checked')).toBe('false');
    expect(mounted.container.textContent).toContain('is not sent.');
    await press();
    expect(theSwitch().getAttribute('aria-checked')).toBe('true');
    expect(mounted.container.textContent).toContain('Every word is sent');
    expect(readSendShortWords(m.state.file)).toBe(true);
    await press();
    expect(theSwitch().getAttribute('aria-checked')).toBe('false');
    expect(m.state.file).not.toContain('sendShortWords');
  });

  test('nothing can be pressed before the file was read, and an edit made elsewhere shows', async () => {
    const m = machine('');
    mounted = await mount(<ShortWordsRow client={null} />);
    expect(theSwitch().disabled).toBe(true);
    await mounted.unmount();
    mounted = await mount(<ShortWordsRow client={m.client} />);
    await idle();
    m.state.file = 'sendShortWords: true\n';
    m.moved();
    await idle();
    expect(theSwitch().getAttribute('aria-checked')).toBe('true');
    await mounted.unmount();
    mounted = null;
    expect(m.watched()).toBe(0);
  });

  test('a refused save says why and shows what the file still says; a held one says what waits', async () => {
    const refused = machine('', { refuse: true });
    mounted = await mount(<ShortWordsRow client={refused.client} />);
    await idle();
    await press();
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain('The machine refused the change.');
    expect(theSwitch().getAttribute('aria-checked')).toBe('false');
    await mounted.unmount();
    const held = machine('', { hold: ['dictated text now goes to groq to be cleaned up'] });
    mounted = await mount(<ShortWordsRow client={held.client} />);
    await idle();
    await press();
    held.moved();
    await idle();
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain('dictated text now goes to groq');
  });
});
