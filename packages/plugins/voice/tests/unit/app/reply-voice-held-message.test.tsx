import { afterEach, describe, expect, test } from 'bun:test';
import { waitingChangeWords } from '@ferretry/kernel/contract';
import { useReplyVoiceSource } from '../../../app/features/settings/elevenlabs-voice.tsx';
import { ELEVENLABS_COST_SENTENCE, ELEVENLABS_PATH, voiceLoosens, VoiceConfigSchema } from '../../../contract/index.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** What the person reads after a move to ElevenLabs is saved but held: what changes, then the cost, in full sentences. */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const ON = VoiceConfigSchema.parse({
  replyVoice: { provider: 'elevenlabs', elevenlabs: { voiceId: 'JBFqnCBsd6RMkjVDRZzb', dailyChars: 50_000 } },
});

function Probe({ client }: { readonly client: Parameters<typeof useReplyVoiceSource>[0] }) {
  const state = useReplyVoiceSource(client);
  return (
    <div>
      <button type="button" data-save onClick={() => void state.save({ provider: 'elevenlabs' })}>
        save
      </button>
      <p data-pending>{state.pending}</p>
    </div>
  );
}

describe('the message after a held move to ElevenLabs', () => {
  test('says what changes, then the cost, ends in one full stop, and never joins sentences with ".;"', async () => {
    const changes = voiceLoosens(undefined, ON);
    let held = false;
    const client = {
      request: async (path: string, _schema: unknown, init?: { method?: string }) => {
        if (init?.method === 'PUT') {
          held = true;
          return { outcome: 'pending', pending: { changes } };
        }
        if (path === ELEVENLABS_PATH)
          return { usage: { day: '2026-12-21', usedChars: 0, dailyChars: 20_000 }, keySet: false, model: 'm' };
        return { text: '', etag: 'e1', ...(held ? { state: 'pending' } : {}) };
      },
    } as unknown as Parameters<typeof useReplyVoiceSource>[0];
    const page = await mount(<Probe client={client} />);
    mounted = page;
    await interact(() => (page.container.querySelector('[data-save]') as HTMLButtonElement).click());
    const said = page.container.querySelector('[data-pending]')?.textContent ?? '';
    // The kernel's own words, never a copy: the sentences the daemon gave (their full stops come off, the words add their own), then the way out.
    expect(said).toBe(waitingChangeWords(changes.map(change => change.replace(/\.$/u, ''))));
    // The cost sentence is in it whole, before any way out is named.
    expect(said).toContain(ELEVENLABS_COST_SENTENCE.replace(/\.$/u, ''));
    expect(said.indexOf(ELEVENLABS_COST_SENTENCE.replace(/\.$/u, ''))).toBeLessThan(said.indexOf('Settings › Files'));
    expect(said).not.toContain('.;');
    expect(said).not.toContain('..');
  });
});
