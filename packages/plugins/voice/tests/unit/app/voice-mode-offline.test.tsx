import { installManualClock, type ManualClock } from '@ferretry/app/testing';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { VoiceModeSettings } from '../../../app/features/settings/voice-mode-settings.tsx';
import { GOOGLE_CHOICES } from '../../../daemon/lib/google/catalog.ts';
import { VoiceEngineViewSchema } from '../../../contract/index.ts';
import { NO_ANSWER_WORDS } from '../../../app/features/settings/voice-mode-unread.tsx';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { advanceBy } from '../../support/app/clock-until.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * Settings › Voice › Voice mode with the machine AWAY (the owner's picture: the heading and nothing under it). The rows that need no
 * machine stand there at once; the rest waits behind the one loader; a wait that runs out says so and offers Try again.
 */

let mounted: Mounted | null = null;
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
  store = new LiveVoiceSettingsStore(storage());
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  clock.restore();
});

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const storage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};
const wait = (ms: number): Promise<void> => interact(() => advanceBy(clock, ms));
const never = (): Promise<never> => new Promise(() => undefined);

let store = new LiveVoiceSettingsStore(storage());
const tree = (createClient: () => Promise<never>, away: boolean, backSignal = 0) => (
  <LiveVoiceSettingsProvider store={store}>
    <VoiceModeSettings
      connection={daemon}
      createClient={createClient}
      readWaitMs={30}
      away={away}
      backSignal={backSignal}
    />
  </LiveVoiceSettingsProvider>
);
const open = async (createClient: () => Promise<never>, away = false) => {
  mounted = await mount(tree(createClient, away));
  return mounted.container;
};

describe('Voice mode while the machine is away', () => {
  test('rows that need no machine stand at once, the rest waits behind one loader', async () => {
    const page = await open(never);
    expect(page.querySelector('[data-setting-id="voice-mode-pause"]')).not.toBeNull();
    expect(page.querySelector('[data-voice-talk-pointer]')).not.toBeNull();
    expect(page.textContent).toContain('Reading the speech engine');
    expect(page.querySelector('[role="alert"]')).toBeNull();
  });

  test('a read that never answers ends in the sentence with Try again, and Try again reads once more', async () => {
    let reads = 0;
    const page = await open(() => {
      reads += 1;
      return never();
    });
    await wait(60);
    expect(page.querySelector('[role="alert"]')?.textContent).toBe(NO_ANSWER_WORDS);
    expect(page.textContent).not.toContain('Reading the speech engine');
    expect(page.querySelector('[data-setting-id="voice-mode-pause"]')).not.toBeNull();
    const before = reads;
    await interact(() => (page.querySelector('[data-voice-engine-retry]') as HTMLButtonElement).click());
    expect(reads).toBe(before + 1);
    expect(page.textContent).toContain('Reading the speech engine');
  });

  test('a machine that is away: no loader, no run-out sentence, no Try again beside the line, and the page reads by itself when it is back', async () => {
    let reads = 0;
    const createClient = () => {
      reads += 1;
      return never();
    };
    const page = await open(createClient, true);
    await wait(100);
    expect(page.textContent).not.toContain('Reading the speech engine');
    expect(page.querySelector('[data-voice-engine-retry]')).toBeNull();
    // No empty row with its own line where the loader would be.
    for (const row of page.querySelectorAll('.fy-vs-body')) expect((row.textContent ?? '').trim()).not.toBe('');
    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(page.querySelector('[data-setting-id="voice-mode-pause"]')).not.toBeNull();
    const before = reads;
    await mounted?.render(tree(createClient, false, 1));
    expect(reads).toBe(before + 1);
    expect(page.textContent).toContain('Reading the speech engine');
  });

  test('a read that fails says why and offers Try again too', async () => {
    const page = await open(() => Promise.reject(new Error('socket closed')));
    await wait(1);
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('socket closed');
    expect(page.querySelector('[data-voice-engine-retry]')?.textContent).toBe('Try again');
  });
});

describe('Voice mode keeps what it read through a short drop of the machine', () => {
  const answer = VoiceEngineViewSchema.parse({
    state: 'ready',
    machine: 'Studio Mac',
    label: 'Parakeet on Google',
    sizeBytes: 614_588_752,
    doneBytes: 0,
    loaded: false,
    choice: {
      selected: 'google',
      options: (['google', 'google-small'] as const).map(id => ({
        id,
        ...GOOGLE_CHOICES[id],
        sizeBytes: id === 'google' ? 614_588_752 : 116_006_768,
      })),
    },
  });

  test('read once, a choice made, the machine goes away and comes back: the same row stands, the choice with it, and it was read again behind it', async () => {
    let reads = 0;
    const client = {
      request: async (path: string, schema: { parse: (value: unknown) => unknown }) => {
        // The panel also reads voice.yaml (the speech model row): an empty file.
        if (path.startsWith('/v1/config/file?')) return schema.parse({ text: '', etag: 'etag-0' });
        if (path.split('?')[0] !== '/v1/voice/engine') throw new Error(`not used here: ${path}`);
        reads += 1;
        return schema.parse(answer);
      },
    };
    const createClient = async () => client as never;
    mounted = await mount(tree(createClient as never, false));
    const page = mounted.container;
    await wait(10);
    expect(page.textContent).not.toContain('Reading the speech engine');
    const row = page.querySelector('[data-setting-id="voice-mode-pause"]');
    expect(row).not.toBeNull();
    const thinker = row?.querySelector<HTMLInputElement>('input[value="thinker"]');
    expect(thinker).not.toBeNull();
    await interact(() => thinker?.click());
    const readOnce = reads;
    expect(readOnce).toBeGreaterThan(0);

    await mounted.render(tree(createClient as never, true));
    await wait(10);
    expect(page.querySelector('[data-setting-id="voice-mode-pause"]')).toBe(row);
    expect(page.textContent).not.toContain('Reading the speech engine');

    await mounted.render(tree(createClient as never, false, 1));
    await wait(10);
    expect(page.querySelector('[data-setting-id="voice-mode-pause"]')).toBe(row);
    expect(thinker?.checked).toBe(true);
    expect(reads).toBeGreaterThan(readOnce);
    expect(page.querySelector('[role="alert"]')).toBeNull();
  });
});
