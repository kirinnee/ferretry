import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { ReactElement } from 'react';
import { decodeLevelFrame, type StreamSnapshot } from '../../../contract/index.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { LockMark, setLockMark } from '../../../app/features/speaker-lock/lock-mark.tsx';
import { LEVEL_COUNTS_NOW, LOCK_LEVELS, speakerStart } from '../../../app/features/speaker-lock/lock-level.ts';
import { StrictnessRow } from '../../../app/features/speaker-lock/strictness-row.tsx';
import { registerSpeakerLock } from '../../../app/features/speaker-lock/speaker-lock.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { MicSource, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import {
  DEFAULT_LIVE_VOICE_SETTINGS,
  LiveVoiceSettingsStore,
  parseLiveVoiceSettings,
} from '../../../app/lib/voice-chat/live-settings.ts';
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount, must, pressKey } from '../../support/app/dom.ts';
import { replyUnit } from '../../support/app/stream-wire.ts';

/**
 * HOW STRICT "ONLY MY VOICE" IS, on the page (owner 2026-12-26): one stored choice shown in Settings and on the small lock, the
 * start record that carries it only when it is not Normal, and the frame that changes it during a call.
 */

let mounted: Mounted | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const off of undo.splice(0)) off();
});

const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 0)));
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;

function rig(settings: Parameters<LiveVoiceSettingsStore['update']>[0]) {
  let listeners!: PluginSocketListeners;
  const sent: (string | Uint8Array)[] = [];
  const socket: PluginSocket = { send: given => void sent.push(given), close: () => undefined };
  const client = {
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      listeners = given;
      return socket;
    },
  };
  const player: ReplyPlayer = {
    play: () => undefined,
    stop: () => undefined,
    position: () => undefined,
    remainingMs: () => 0,
    close: () => undefined,
  };
  const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
  const device: SpeakerPort = {
    supported: true,
    voices: () => [],
    unlock: () => undefined,
    speak: () => undefined,
    stop: () => undefined,
    onCut: () => () => undefined,
  };
  const settingsStore = new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined });
  settingsStore.update(settings);
  const store = createVoiceModeStore();
  undo.push(registerSpeakerLock(store));
  const controller = createReadAloud({ speaker: device, language: () => 'en-US' });
  const tree = (): ReactElement => (
    <LiveVoiceSettingsProvider store={settingsStore}>
      <ReadAloudProvider controller={controller}>
        <VoiceModeSlot
          client={client}
          createMic={() => mic}
          createPlayer={() => player}
          deviceSpeaker={() => device}
          fallback={<textarea data-composer="" />}
          ferretId="ferret-1"
          store={store}
          turn={{ state: 'your-turn', live: true }}
        />
        <LockMark ferretId="ferret-1" />
      </ReadAloudProvider>
    </LiveVoiceSettingsProvider>
  );
  return { store, tree, sent, settingsStore, listeners: () => listeners };
}

async function begin(r: ReturnType<typeof rig>, lock: 'locked' | 'learning' = 'locked'): Promise<void> {
  mounted = await mount(r.tree());
  await interact(() => r.store.start('ferret-1', 'desk'));
  await interact(() => r.listeners().onOpen?.());
  await settle();
  await interact(() =>
    r
      .listeners()
      .onFrame?.(
        replyUnit({ nonce: 'eeeeeeeeeeeeeeee', reply: 'ready', speaker: { lock } } as Partial<StreamSnapshot>),
      ),
  );
}

const levelFrames = (r: ReturnType<typeof rig>) =>
  r.sent
    .filter((one): one is string => typeof one === 'string')
    .map(one => decodeLevelFrame(one))
    .filter(one => one !== undefined);

describe('what is stored', () => {
  test('Normal is the default; an older record without the field, or with a bad one, reads Normal; the format number stays', () => {
    expect(DEFAULT_LIVE_VOICE_SETTINGS.lockLevel).toBe('normal');
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, lockToMyVoice: true })).lockLevel).toBe('normal');
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, lockLevel: 'wild' })).lockLevel).toBe('normal');
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, lockLevel: 'strict' })).lockLevel).toBe('strict');
    expect(parseLiveVoiceSettings(JSON.stringify({ format: 1, lockLevel: 'loose' })).format).toBe(1);
  });

  test('every level has a word and a plain line, and no line carries a number', () => {
    expect(LOCK_LEVELS.map(choice => choice.label)).toEqual(['Loose', 'Normal', 'Strict']);
    for (const choice of LOCK_LEVELS) expect(choice.line).not.toMatch(/\d/u);
    expect(LEVEL_COUNTS_NOW).not.toMatch(/\d/u);
  });
});

describe('the start record carries the level only when it is not Normal', () => {
  test('the lock off, or Normal: no key at all', () => {
    expect(speakerStart({ lockToMyVoice: false, lockLevel: 'strict' })).toEqual({ speaker: 'off' });
    expect(speakerStart({ lockToMyVoice: true, lockLevel: 'normal' })).toEqual({ speaker: 'on' });
    expect(speakerStart({ lockToMyVoice: true, lockLevel: 'loose' })).toEqual({ speaker: 'on', speakerLevel: 'loose' });
    expect(speakerStart({ lockToMyVoice: true, lockLevel: 'strict' })).toEqual({
      speaker: 'on',
      speakerLevel: 'strict',
    });
  });

  test('the real stream start follows it', async () => {
    const normal = rig({ lockToMyVoice: true });
    await begin(normal);
    expect('speakerLevel' in JSON.parse(normal.sent[0] as string)).toBe(false);
    await mounted?.unmount();
    for (const off of undo.splice(0)) off();
    const strict = rig({ lockToMyVoice: true, lockLevel: 'strict' });
    await begin(strict);
    expect(JSON.parse(strict.sent[0] as string)).toMatchObject({ speaker: 'on', speakerLevel: 'strict' });
  });
});

describe('a change during the call', () => {
  test('goes to the machine as one level frame each time, and the start sent none', async () => {
    const r = rig({ lockToMyVoice: true });
    await begin(r);
    expect(levelFrames(r)).toEqual([]);
    await interact(() => r.settingsStore.update({ lockLevel: 'strict' }));
    await settle();
    expect(levelFrames(r)).toEqual([{ t: 'level', level: 'strict' }]);
    await interact(() => r.settingsStore.update({ lockLevel: 'normal' }));
    await settle();
    expect(levelFrames(r)).toEqual([
      { t: 'level', level: 'strict' },
      { t: 'level', level: 'normal' },
    ]);
  });
});

describe('a change before the stream has opened', () => {
  test('is sent once it has opened, and nothing is sent when the level is back at the one the start carried', async () => {
    const r = rig({ lockToMyVoice: true });
    mounted = await mount(r.tree());
    await interact(() => r.store.start('ferret-1', 'desk'));
    await interact(() => r.settingsStore.update({ lockLevel: 'strict' }));
    await settle();
    expect(levelFrames(r)).toEqual([]);
    await interact(() => r.listeners().onOpen?.());
    await settle();
    expect(levelFrames(r)).toEqual([{ t: 'level', level: 'strict' }]);
  });

  test('a round trip before it opened (strict, then normal again) sends nothing', async () => {
    const r = rig({ lockToMyVoice: true });
    mounted = await mount(r.tree());
    await interact(() => r.store.start('ferret-1', 'desk'));
    await interact(() => r.settingsStore.update({ lockLevel: 'strict' }));
    await interact(() => r.settingsStore.update({ lockLevel: 'normal' }));
    await interact(() => r.listeners().onOpen?.());
    await settle();
    expect(levelFrames(r)).toEqual([]);
  });
});

describe('the small lock', () => {
  // The menu is drawn in the page's body, outside the composer, so it is looked up in the document, not in the mounted tree.
  const rows = () => [...document.querySelectorAll('[role="menuitemcheckbox"]')] as HTMLElement[];
  const menu = () => document.querySelector('[role="menu"]') as HTMLElement | null;

  test('wears the word of the level, opens the app menu of the three with a mark at the chosen one, and sets the same choice', async () => {
    const r = rig({ lockToMyVoice: true });
    await begin(r);
    const button = must(q('.fy-speaker-mark__button') as HTMLElement | null, 'the lock button');
    expect(button.textContent).toBe('Normal');
    expect(button.getAttribute('aria-label')).toBe('Voice lock: Normal');
    expect(button.getAttribute('title')).toBe('Voice lock: Normal');
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(q('[data-speaker-status]')?.textContent).toBe('Locked to your voice');

    await interact(() => button.click());
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(menu()?.getAttribute('aria-label')).toBe('How strict');
    expect(rows().map(row => row.textContent?.replace(/\s+/gu, ' '))).toEqual(
      LOCK_LEVELS.map(choice => expect.stringContaining(choice.label)),
    );
    expect(rows().map(row => row.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(menu()?.parentElement?.textContent).toContain(LEVEL_COUNTS_NOW);
    // Outside the lock and outside the composer: a finger rule on the composer's buttons never reaches its rows or its backdrop.
    expect(menu()?.closest('.fy-speaker-mark')).toBeNull();
    expect(menu()?.closest('.fy-composer-row')).toBeNull();

    await interact(() => rows()[2]?.click());
    expect(r.settingsStore.get().lockLevel).toBe('strict');
    expect(menu()).toBeNull();
    expect(must(q('.fy-speaker-mark__button'), 'the button').textContent).toBe('Strict');
    await settle();
    expect(levelFrames(r)).toEqual([{ t: 'level', level: 'strict' }]);
  });

  test('while it is still learning the mark is the icon alone, and a press opens the same menu', async () => {
    const r = rig({ lockToMyVoice: true, lockLevel: 'strict' });
    await begin(r, 'learning');
    const button = must(q('.fy-speaker-mark__button') as HTMLElement | null, 'the lock button');
    expect(q('.fy-speaker-mark__word')).toBeNull();
    expect(button.getAttribute('aria-label')).toBe('Learning your voice…');
    await interact(() => button.click());
    expect(rows()).toHaveLength(3);
  });

  test('the arrows walk the rows and the focus STAYS when the lock is drawn again meanwhile', async () => {
    const r = rig({ lockToMyVoice: true });
    await begin(r);
    await interact(() => (must(q('.fy-speaker-mark__button'), 'the button') as HTMLElement).click());
    await interact(() => pressKey(must(menu(), 'the menu'), 'ArrowDown'));
    const walked = document.activeElement;
    expect(rows()).toContain(walked as HTMLElement);
    // The lock is drawn again (its sentence changed): the focus must not jump back to the chosen row.
    await interact(() => setLockMark('ferret-1', { kind: 'locked', sentence: 'Locked to your voice, again' }));
    expect(document.activeElement).toBe(walked);
    expect(menu()).not.toBeNull();
  });

  test('Escape closes the menu, changes nothing and gives the focus back to the lock; a press elsewhere closes it too', async () => {
    const r = rig({ lockToMyVoice: true });
    await begin(r);
    const button = must(q('.fy-speaker-mark__button') as HTMLElement | null, 'the lock button');
    await interact(() => button.click());
    await interact(() => pressKey(document, 'Escape'));
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(button);
    await interact(() => button.click());
    // A press beside the menu lands on the menu's own backdrop.
    const backdrop = must(document.querySelector('button[aria-label="Close menu"]'), 'the backdrop');
    await interact(() => backdrop.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(menu()).toBeNull();
    expect(r.settingsStore.get().lockLevel).toBe('normal');
  });
});

describe('the Settings row', () => {
  test('is drawn only while Only my voice is on, says Normal at first, and a press on Strict changes the lock\'s word too', async () => {
    const store = new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined });
    setLockMark('ferret-1', { kind: 'locked', sentence: 'Locked to your voice' });
    undo.push(() => setLockMark('ferret-1', null));
    mounted = await mount(
      <LiveVoiceSettingsProvider store={store}>
        <StrictnessRow />
        <LockMark ferretId="ferret-1" />
      </LiveVoiceSettingsProvider>,
    );
    const radio = (level: string) => q(`input[type="radio"][value="${level}"]`) as HTMLInputElement | null;
    // The switch is off (the default): no row.
    expect(mounted.container.textContent).not.toContain('How strict');
    expect(radio('normal')).toBeNull();

    await interact(() => store.update({ lockToMyVoice: true }));
    expect(mounted.container.textContent).toContain('How strict');
    expect(mounted.container.textContent).toContain('The usual balance.');
    expect(mounted.container.textContent).toContain(LEVEL_COUNTS_NOW);
    expect(radio('normal')?.checked).toBe(true);
    expect(must(q('.fy-speaker-mark__button'), 'the lock').textContent).toBe('Normal');

    await interact(() => must(radio('strict'), 'the Strict choice').click());
    expect(store.get().lockLevel).toBe('strict');
    expect(radio('strict')?.checked).toBe(true);
    expect(mounted.container.textContent).toContain('Keeps other voices out more often');
    expect(must(q('.fy-speaker-mark__button'), 'the lock').textContent).toBe('Strict');

    await interact(() => store.update({ lockToMyVoice: false }));
    expect(mounted.container.textContent).not.toContain('How strict');
    // The choice is kept while the switch is off (it is the person's, not the switch's).
    expect(store.get().lockLevel).toBe('strict');
  });
});
