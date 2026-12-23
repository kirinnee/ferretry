import { installManualClock, type ManualClock } from '@ferretry/app/testing';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { VoiceModeSettings } from '../../../app/features/settings/voice-mode-settings.tsx';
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

const tree = (createClient: () => Promise<never>, online: boolean) => (
  <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(storage())}>
    <VoiceModeSettings connection={daemon} createClient={createClient} readWaitMs={30} online={online} />
  </LiveVoiceSettingsProvider>
);
const open = async (createClient: () => Promise<never>, online = true) => {
  mounted = await mount(tree(createClient, online));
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

  test('a machine known to be offline: no loader, no run-out sentence, and the page reads by itself when it is back', async () => {
    let reads = 0;
    const createClient = () => {
      reads += 1;
      return never();
    };
    const page = await open(createClient, false);
    await wait(100);
    expect(page.textContent).not.toContain('Reading the speech engine');
    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(page.querySelector('[data-setting-id="voice-mode-pause"]')).not.toBeNull();
    const before = reads;
    await mounted?.render(tree(createClient, true));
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
