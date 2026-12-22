import { afterEach, describe, expect, test } from 'bun:test';
import { ReplyVoiceSourceRow, useReplyVoiceSource } from '../../../app/features/settings/elevenlabs-voice.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { ELEVENLABS_COST_SENTENCE, ELEVENLABS_HELD_CHANGE, ELEVENLABS_PATH } from '../../../contract/index.ts';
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
function machine(start: { text: string; held?: readonly string[] }) {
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
        // The machine holds a move to ElevenLabs, and puts anything else into effect.
        file.held = text.includes('elevenlabs') ? [ELEVENLABS_HELD_CHANGE] : undefined;
        return schema.parse({
          outcome: file.held === undefined ? 'applied' : 'pending',
          pending: { changes: file.held ?? [] },
        });
      }
      if (path === '/v1/config/status') {
        return schema.parse({
          pending: file.held === undefined ? [] : [{ path: 'voice.yaml', etag: 'e', changes: file.held }],
        });
      }
      if (path.startsWith('/v1/config/file')) return schema.parse({ text: file.text, etag: 'e' });
      if (path === ELEVENLABS_PATH) {
        return schema.parse({
          usage: { day: '2026-12-22', usedChars: 0, dailyChars: 20_000 },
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
    const { client, puts } = machine({ text: FILE_ELEVEN, held: [ELEVENLABS_HELD_CHANGE] });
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
    const { client, puts } = machine({ text: FILE_ELEVEN, held: [ELEVENLABS_HELD_CHANGE] });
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
    const { client, puts } = machine({ text: FILE_ELEVEN, held: [ELEVENLABS_HELD_CHANGE] });
    await mountRow(client as never);
    await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
    await interact(() => Promise.resolve());
    await interact(() => Promise.resolve());
    expect(puts).toHaveLength(1);
    // The kernel's own words (`waitingChangeWords`): what waits is named, and the way out is to LOOK in Settings › Files first.
    expect(q('[data-voice-reply-pending]')?.textContent).toContain('A change is waiting:');
    expect(q('[data-voice-reply-pending]')?.textContent).toContain('Settings › Files');
    expect(q('[data-voice-eleven-ask]')).toBeNull();
    expect(source()).toBe('kokoro');
  });

  test('ElevenLabs already in effect with another change waiting (a higher limit): no question, the row says ElevenLabs', async () => {
    const { client } = machine({
      text: FILE_ELEVEN,
      held: ['the most ElevenLabs may speak in a day rises to 50,000 characters'],
    });
    await mountRow(client as never);
    expect(source()).toBe('elevenlabs');
    expect(q('[data-voice-eleven-ask]')).toBeNull();
  });

  test('nothing held, or something else held: no question, the file says what is chosen', async () => {
    const { client } = machine({ text: FILE_ELEVEN });
    await mountRow(client as never);
    expect(source()).toBe('elevenlabs');
    expect(q('[data-voice-eleven-ask]')).toBeNull();
    const other = machine({ text: FILE_KOKORO, held: ['something new'] });
    await mounted?.unmount();
    await mountRow(other.client as never);
    expect(source()).toBe('kokoro');
    expect(q('[data-voice-eleven-ask]')).toBeNull();
  });
});
