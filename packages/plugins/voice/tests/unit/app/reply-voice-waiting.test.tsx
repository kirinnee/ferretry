import { afterEach, describe, expect, test } from 'bun:test';
import { ReplyVoiceSourceRow, useReplyVoiceSource } from '../../../app/features/settings/elevenlabs-voice.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { ELEVENLABS_COST_SENTENCE, ELEVENLABS_PATH, type ReplyProvider } from '../../../contract/index.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** A change to ElevenLabs the machine HOLDS must read as waiting, never as chosen, and must be asked before anything is saved. */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const FILE_ELEVEN = 'replyVoice:\n  provider: elevenlabs\n';
const FILE_KOKORO = 'replyVoice:\n  provider: kokoro\n';

/** A machine: the file as it is on disk (and whether a change waits), what is in effect, and every write it was sent. */
function machine(start: { text: string; state?: string; inEffect: ReplyProvider }) {
  const file = { ...start };
  const puts: string[] = [];
  const client = {
    request: async (
      path: string,
      schema: { parse: (value: unknown) => unknown },
      init?: { method?: string; body?: string },
    ) => {
      if (path.startsWith('/v1/config/file') && init?.method === 'PUT') {
        const text = (JSON.parse(String(init.body)) as { text: string }).text;
        puts.push(text);
        file.text = text;
        // The machine puts a move to ElevenLabs on hold, and anything else into effect.
        file.state = text.includes('elevenlabs') ? 'pending' : undefined;
        file.inEffect = text.includes('elevenlabs') ? file.inEffect : 'kokoro';
        return schema.parse({ outcome: file.state === 'pending' ? 'pending' : 'applied', pending: { changes: ['x'] } });
      }
      if (path.startsWith('/v1/config/file')) {
        return schema.parse({ text: file.text, etag: 'e', ...(file.state === undefined ? {} : { state: file.state }) });
      }
      if (path === ELEVENLABS_PATH) {
        return schema.parse({
          usage: { day: '2026-12-22', usedChars: 0, dailyChars: 20_000 },
          provider: file.inEffect,
          keySet: false,
          model: 'm',
        });
      }
      throw new Error(`not in this fake: ${path}`);
    },
  };
  return { client, puts };
}

function Row({ client }: { readonly client: Parameters<typeof useReplyVoiceSource>[0] }) {
  const state = useReplyVoiceSource(client);
  return (
    <ReplyVoiceSourceRow
      state={state}
      machine="desk"
      connection={daemonConnection({ daemonId: 'd', baseUrl: 'https://d.invalid', deviceId: 'x' })}
      speechReady={false}
    />
  );
}

const mountRow = async (client: Parameters<typeof useReplyVoiceSource>[0]) => {
  mounted = await mount(
    <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
      <Row client={client} />
    </LiveVoiceSettingsProvider>,
  );
  await interact(() => Promise.resolve());
  await interact(() => Promise.resolve());
};
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;
const source = (): string | null | undefined => q('[data-voice-reply-source]')?.getAttribute('data-voice-reply-source');

describe('ElevenLabs waiting for the owner', () => {
  test('the file names ElevenLabs but the machine holds it: the row says the free voice is reading, shows the cost and asks, and saves nothing', async () => {
    const { client, puts } = machine({ text: FILE_ELEVEN, state: 'pending', inEffect: 'kokoro' });
    await mountRow(client as never);
    expect(source()).toBe('kokoro');
    expect(q('[data-voice-eleven-picker]')).toBeNull();
    expect(q('[data-voice-eleven-waiting]')?.textContent).toContain('waiting for you');
    expect(q('[data-voice-eleven-ask]')?.textContent).toContain(ELEVENLABS_COST_SENTENCE);
    expect(q('[data-voice-eleven-yes]')?.textContent).toBe('Use ElevenLabs');
    expect(q('[data-voice-eleven-no]')?.textContent).toBe('Not now');
    expect(puts).toEqual([]);
  });

  test('"Not now" puts the provider back to what is in effect, and nothing waits for it any more', async () => {
    const { client, puts } = machine({ text: FILE_ELEVEN, state: 'pending', inEffect: 'kokoro' });
    await mountRow(client as never);
    await interact(() => (q('[data-voice-eleven-no]') as HTMLButtonElement).click());
    await interact(() => Promise.resolve());
    await interact(() => Promise.resolve());
    expect(puts).toHaveLength(1);
    expect(puts[0]).not.toContain('elevenlabs');
    expect(q('[data-voice-eleven-ask]')).toBeNull();
    expect(source()).toBe('kokoro');
  });

  test('a yes saves ElevenLabs and says it is saved but not in effect; the question is not asked a second time', async () => {
    const { client, puts } = machine({ text: FILE_ELEVEN, state: 'pending', inEffect: 'kokoro' });
    await mountRow(client as never);
    await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
    await interact(() => Promise.resolve());
    await interact(() => Promise.resolve());
    expect(puts).toHaveLength(1);
    expect(q('[data-voice-reply-pending]')?.textContent).toContain('not in effect until you confirm it');
    expect(q('[data-voice-eleven-ask]')).toBeNull();
    expect(source()).toBe('kokoro');
  });

  test('ElevenLabs already in effect with another change waiting (a higher limit): no question, the row says ElevenLabs', async () => {
    const { client } = machine({ text: FILE_ELEVEN, state: 'pending', inEffect: 'elevenlabs' });
    await mountRow(client as never);
    expect(source()).toBe('elevenlabs');
    expect(q('[data-voice-eleven-ask]')).toBeNull();
  });

  test('an unknown or missing state counts as today: no question, the file says what is chosen', async () => {
    const { client } = machine({ text: FILE_ELEVEN, inEffect: 'elevenlabs' });
    await mountRow(client as never);
    expect(source()).toBe('elevenlabs');
    expect(q('[data-voice-eleven-ask]')).toBeNull();
    const other = machine({ text: FILE_KOKORO, state: 'something-new', inEffect: 'kokoro' });
    await mounted?.unmount();
    await mountRow(other.client as never);
    expect(source()).toBe('kokoro');
    expect(q('[data-voice-eleven-ask]')).toBeNull();
  });
});
