import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { type ReactElement, useState } from 'react';
import { decodeSpeakerFrame, type StreamSnapshot } from '../../../contract/index.ts';
import { LiveDraftBubbles } from '../../../app/components/live-draft.tsx';
import { LockMark } from '../../../app/features/speaker-lock/lock-mark.tsx';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { registerSpeakerLock } from '../../../app/features/speaker-lock/speaker-lock.tsx';
import {
  HIDDEN,
  NOT_SENT_LABELS,
  NOTE_SENTENCES,
  SPEAKER_ASK_SENTENCE,
  speakerView,
} from '../../../app/features/speaker-lock/speaker-view.ts';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { draftOnSnapshot, draftOnWords, MAX_NOT_SENT, NO_DRAFTS } from '../../../app/lib/voice-mode/draft.ts';
import type { MicSource, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import type { SpeakerPort, SpeakRequest } from '../../../app/lib/voice-chat/ports.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createVoiceModeStore, useVoiceMode } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { replyUnit } from '../../support/app/stream-wire.ts';

/**
 * SPEAKER LOCK ON THE PAGE: the setting reaches the start record; a snapshot's `speaker` key becomes the quiet status line, the one
 * dismissable "cannot run" note and the question's card (a tap sends the answer frame and hides the card at once); a turn the
 * lock did not send stays as a greyed bubble with its reason and is never a message; and a snapshot with no `speaker` draws what
 * it always drew.
 */

let mounted: Mounted | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const off of undo.splice(0)) off();
});

const NONCE = 'eeeeeeeeeeeeeeee';
const frame = (patch: Partial<StreamSnapshot> = {}): Uint8Array =>
  replyUnit({ nonce: NONCE, reply: 'ready', ...patch });
const words = (text: string, rev: number, final = false, turn = 0): Partial<StreamSnapshot> => ({
  words: { turn, rev, offset: 0, total: text.length, text, final },
});
const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 0)));

/** `settings` defaults to the lock ON (what most of these tests are about); the default of a fresh device is tested on its own below. */
function rig(settings: Partial<{ lockToMyVoice: boolean; replyOnPhone: boolean }> = { lockToMyVoice: true }) {
  let listeners!: PluginSocketListeners;
  const sent: (string | Uint8Array)[] = [];
  const said: SpeakRequest[] = [];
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
    speak: request => void said.push(request),
    stop: () => undefined,
    onCut: () => () => undefined,
  };
  const settingsStore = new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined });
  settingsStore.update(settings);
  const store = createVoiceModeStore();
  undo.push(registerSpeakerLock(store));
  function Above() {
    const [rows] = useState<{ send?: { sendId: string } }[]>([]);
    return <LiveDraftBubbles drafts={useVoiceMode(store, 'ferret-1').drafts ?? []} rows={rows} />;
  }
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
        <Above />
        <LockMark ferretId="ferret-1" />
      </ReadAloudProvider>
    </LiveVoiceSettingsProvider>
  );
  return { store, tree, sent, said, listeners: () => listeners };
}

async function begin(r: ReturnType<typeof rig>): Promise<void> {
  mounted = await mount(r.tree());
  await interact(() => r.store.start('ferret-1', 'desk'));
  await interact(() => r.listeners().onOpen?.());
  await settle();
}
const hear = (r: ReturnType<typeof rig>, patch: Partial<StreamSnapshot> = {}) =>
  interact(() => r.listeners().onFrame?.(frame(patch)));
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;
const text = (selector: string): string => q(selector)?.textContent ?? '';
const answers = (r: ReturnType<typeof rig>) =>
  r.sent
    .filter((one): one is string => typeof one === 'string')
    .map(one => decodeSpeakerFrame(one))
    .filter(one => one !== undefined);

describe('the setting reaches the start record', () => {
  test('off by default (owner 2026-12-25): a fresh device starts the stream with speaker "off" and shows no lock mark, note or question', async () => {
    const r = rig({});
    await begin(r);
    expect(JSON.parse(r.sent[0] as string)).toMatchObject({ purpose: 'chat', speaker: 'off' });
    await hear(r, { speaker: { lock: 'off' } });
    expect(q('[data-speaker-mark]')).toBeNull();
    expect(q('[data-speaker-note]')).toBeNull();
    expect(q('[data-speaker-ask]')).toBeNull();
  });

  test('turned on in Settings ("Only my voice"): the stream starts with speaker "on"', async () => {
    const r = rig({ lockToMyVoice: true });
    await begin(r);
    expect(JSON.parse(r.sent[0] as string)).toMatchObject({ purpose: 'chat', speaker: 'on' });
  });
});

describe('the view of a snapshot', () => {
  test('no speaker key: nothing at all', () => {
    expect(speakerView(undefined, new Set())).toBe(HIDDEN);
  });

  test('learning and locked have a sentence; off says nothing; a lock that does not run, or not yet, is a note, not a status', () => {
    expect(speakerView({ lock: 'learning' }, new Set()).status).toBe('Learning your voice…');
    expect(speakerView({ lock: 'locked' }, new Set()).status).toBe('Locked to your voice');
    expect(speakerView({ lock: 'off' }, new Set())).toMatchObject({ status: null, note: null, ask: null });
    for (const lock of ['unavailable', 'coming', 'failed'] as const)
      expect(speakerView({ lock }, new Set())).toMatchObject({ status: null, note: lock });
  });

  test('an open question shows until it is answered; a lock that is off or cannot run never asks', () => {
    expect(speakerView({ lock: 'locked', ask: 3 }, new Set()).ask).toBe(3);
    expect(speakerView({ lock: 'locked', ask: 3 }, new Set([3])).ask).toBeNull();
    expect(speakerView({ lock: 'off', ask: 3 }, new Set()).ask).toBeNull();
    expect(speakerView({ lock: 'unavailable', ask: 3 }, new Set()).ask).toBeNull();
  });
});

describe('dropped turns stay greyed (the live draft)', () => {
  const dropped = (turn: number, code: string, state = NO_DRAFTS) =>
    draftOnSnapshot(state, {
      nonce: NONCE,
      state: 'listening',
      turn: turn + 1,
      last: { turn, outcome: 'dropped', code },
    } as StreamSnapshot);

  test('another voice: the words stay, marked not sent, and the final text lands even after the drop', () => {
    let state = draftOnWords(NO_DRAFTS, { turn: 0, text: 'and the weather', final: false });
    state = dropped(0, 'other_speaker', state);
    expect(state.drafts).toEqual([{ turn: 0, text: 'and the weather', final: false, notSent: 'other_speaker' }]);
    state = draftOnWords(state, { turn: 0, text: 'and the weather tonight', final: true });
    expect(state.drafts[0]).toMatchObject({ text: 'and the weather tonight', final: true, notSent: 'other_speaker' });
  });

  test('too short to tell keeps its own reason; an ordinary drop (no words) still removes the draft', () => {
    const base = draftOnWords(NO_DRAFTS, { turn: 0, text: 'yeah', final: true });
    expect(dropped(0, 'speaker_unsure', base).drafts[0]?.notSent).toBe('speaker_unsure');
    expect(dropped(0, 'no_words', base).drafts).toEqual([]);
  });

  test('a drop that comes before any words holds an empty draft for the final words', () => {
    const state = dropped(0, 'other_speaker');
    expect(state.drafts).toEqual([{ turn: 0, text: '', final: false, notSent: 'other_speaker' }]);
    expect(draftOnWords(state, { turn: 0, text: 'hello there', final: true }).drafts[0]?.text).toBe('hello there');
  });

  test('only the last few are kept, and the next message that sends takes them away', () => {
    let state = NO_DRAFTS;
    for (const turn of [0, 1, 2]) {
      state = draftOnWords(state, { turn, text: `tv ${turn}`, final: true });
      state = dropped(turn, 'other_speaker', state);
    }
    expect(state.drafts.map(draft => draft.turn)).toEqual([1, 2]);
    expect(state.drafts).toHaveLength(MAX_NOT_SENT);
    state = draftOnSnapshot(state, {
      nonce: NONCE,
      state: 'working',
      turn: 4,
      last: { turn: 3, outcome: 'sent', sendId: 's-3' },
    } as StreamSnapshot);
    expect(state.drafts.filter(draft => draft.notSent !== undefined)).toEqual([]);
  });
});

describe('what the page draws', () => {
  test('a snapshot with no speaker key draws what it always drew: the composer, nothing else', async () => {
    const r = rig();
    await begin(r);
    await hear(r);
    await hear(r, { state: 'hearing', turn: 0, ...words('hello', 0) });
    expect(q('.fy-speaker')).toBeNull();
    expect(q('.fy-voice-chip')).toBeNull();
    expect([...(mounted?.container.querySelectorAll('[data-live-draft]') ?? [])].map(n => n.textContent)).toEqual([
      'hello',
    ]);
  });

  test('the lock mark: learning, then locked; off draws nothing', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'learning' } });
    expect(text('[data-speaker-status]')).toBe('Learning your voice…');
    await hear(r, { speaker: { lock: 'locked', verdict: 'me' } });
    expect(text('[data-speaker-status]')).toBe('Locked to your voice');
    // No line and no card: the lock takes no height in the page.
    expect(q('.fy-speaker')).toBeNull();
    await hear(r, { speaker: { lock: 'off' } });
    expect(q('[data-speaker-mark]')).toBeNull();
  });

  test('a dropped turn is a greyed bubble with its reason, never a chat message', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'locked' }, state: 'hearing', turn: 0, ...words('buy it now', 0) });
    await hear(r, {
      speaker: { lock: 'locked', verdict: 'other' },
      state: 'listening',
      turn: 1,
      ...words('buy it now today', 1, true),
      last: { turn: 0, outcome: 'dropped', code: 'other_speaker' },
    });
    const bubble = q('.fy-voice-chip');
    expect(bubble?.querySelector('.fy-voice-chip__words')?.textContent).toBe('buy it now today');
    expect(bubble?.querySelector('.fy-voice-chip__why')?.textContent).toBe(`· ${NOT_SENT_LABELS.other_speaker}`);
    expect(bubble?.getAttribute('data-live-draft-not-sent')).toBe('other_speaker');
    // The machine sent nothing for it: no chat row names it, and no draft claims a send id.
    expect(q('[data-live-draft][data-live-draft-final]')).toBeNull();
  });

  test('too short to tell has its own label', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'locked' }, state: 'hearing', turn: 0, ...words('yeah', 0, true) });
    await hear(r, {
      speaker: { lock: 'locked', verdict: 'unsure' },
      state: 'listening',
      turn: 1,
      last: { turn: 0, outcome: 'dropped', code: 'speaker_unsure' },
    });
    expect(text('.fy-voice-chip__why')).toBe('· not sent, too short');
  });
});

describe('the question', () => {
  test('shows the sentence and three buttons; a tap sends the answer frame and hides the card at once', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'locked', ask: 0 } });
    expect(text('.fy-speaker__ask p')).toBe(SPEAKER_ASK_SENTENCE);
    const buttons = [...(mounted?.container.querySelectorAll('[data-speaker-answer]') ?? [])];
    expect(buttons.map(button => [button.getAttribute('data-speaker-answer'), button.textContent])).toEqual([
      ['me', "It's me"],
      ['admit', 'Let them in'],
      ['ignore', 'Ignore them'],
    ]);
    await interact(() => (buttons[1] as HTMLElement).click());
    expect(answers(r)).toEqual([{ t: 'speaker', ask: 0, answer: 'admit' }]);
    expect(q('.fy-speaker__ask')).toBeNull();
    // The machine's next snapshot may still carry the question for a moment: it stays hidden until a NEW one.
    await hear(r, { speaker: { lock: 'locked', ask: 0 } });
    expect(q('.fy-speaker__ask')).toBeNull();
    await hear(r, { speaker: { lock: 'locked' } });
    await hear(r, { speaker: { lock: 'locked', ask: 1 } });
    expect(q('.fy-speaker__ask')).not.toBeNull();
    await interact(() => (q('[data-speaker-answer="ignore"]') as HTMLElement).click());
    expect(answers(r).at(-1)).toEqual({ t: 'speaker', ask: 1, answer: 'ignore' });
  });

  test("every answer is the exact frame the machine reads: It's me is `me`", async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'learning', ask: 4 } });
    await interact(() => (q('[data-speaker-answer="me"]') as HTMLElement).click());
    expect(answers(r)).toEqual([{ t: 'speaker', ask: 4, answer: 'me' }]);
  });

  test("after It's me, learning again asks for a sentence until the lock locks again", async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'locked', ask: 4 } });
    await interact(() => (q('[data-speaker-answer="me"]') as HTMLElement).click());
    await hear(r, { speaker: { lock: 'locked' } });
    expect(text('[data-speaker-status]')).toBe('Locked to your voice');
    await hear(r, { speaker: { lock: 'learning' } });
    expect(text('[data-speaker-status]')).toBe('Learning your voice — say a sentence');
    await hear(r, { speaker: { lock: 'locked' } });
    expect(text('[data-speaker-status]')).toBe('Locked to your voice');
    await hear(r, { speaker: { lock: 'learning' } });
    expect(text('[data-speaker-status]')).toBe('Learning your voice…');
  });

  test("the page does not speak it when the machine's voice is the reply voice", async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'locked', ask: 0 } });
    await hear(r, { speaker: { lock: 'locked', ask: 0 } });
    expect(r.said).toEqual([]);
  });

  test("the phone's own voice speaks it, once per question", async () => {
    const r = rig({ replyOnPhone: true });
    await begin(r);
    await hear(r, { speaker: { lock: 'locked', ask: 0 } });
    await hear(r, { speaker: { lock: 'locked', ask: 0 } });
    expect(r.said.map(request => request.segments)).toEqual([[SPEAKER_ASK_SENTENCE]]);
    await hear(r, { speaker: { lock: 'locked' } });
    await hear(r, { speaker: { lock: 'locked', ask: 1 } });
    // The first line is still being said (one line at a time), so the second waits behind it: it is queued, not repeated.
    expect(r.said.length).toBeGreaterThanOrEqual(1);
    expect(r.said.every(request => request.segments[0] === SPEAKER_ASK_SENTENCE)).toBe(true);
  });
});

describe('a machine that cannot run the lock', () => {
  test('says so once, as a dismissable note, and does not say it again', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'unavailable' } });
    expect(text('[data-speaker-note]')).toBe(NOTE_SENTENCES.unavailable);
    expect(q('[data-speaker-status]')).toBeNull();
    await hear(r, { speaker: { lock: 'unavailable' } });
    expect(mounted?.container.querySelectorAll('[data-speaker-note]')).toHaveLength(1);
    await interact(() => (q('[data-speaker-note-dismiss]') as HTMLElement).click());
    expect(q('[data-speaker-note]')).toBeNull();
    await hear(r, { speaker: { lock: 'unavailable' } });
    expect(q('[data-speaker-note]')).toBeNull();
  });
});

describe('a lock that is still being downloaded', () => {
  const note = (): string | null => q('[data-speaker-note]')?.getAttribute('data-speaker-note') ?? null;

  test('the call says so; the note goes by itself when the lock joins, and once it holds the voice that is said until the person speaks again', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'coming' } });
    expect(text('[data-speaker-note]')).toBe(NOTE_SENTENCES.coming);
    expect(q('[data-speaker-status]')).toBeNull();
    // It has joined and knows nobody yet: the mark says learning, and no sentence promises more.
    await hear(r, { speaker: { lock: 'learning' } });
    expect(note()).toBeNull();
    expect(text('[data-speaker-status]')).toBe('Learning your voice…');
    await hear(r, { state: 'working', turn: 1, speaker: { lock: 'locked' } });
    expect(text('[data-speaker-note]')).toBe(NOTE_SENTENCES.joined);
    await hear(r, { state: 'listening', turn: 2, speaker: { lock: 'locked' } });
    expect(note()).toBe('joined');
    await hear(r, { state: 'hearing', turn: 2, speaker: { lock: 'locked' } });
    expect(note()).toBeNull();
    await hear(r, { state: 'listening', turn: 3, speaker: { lock: 'locked' } });
    expect(note()).toBeNull();
  });

  test('a lock that was there from the start never says that it joined', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'learning' } });
    await hear(r, { speaker: { lock: 'locked' } });
    expect(note()).toBeNull();
  });

  test('put away while it waits, it is not said again; that the download failed still is', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'coming' } });
    await interact(() => (q('[data-speaker-note-dismiss]') as HTMLElement).click());
    await hear(r, { speaker: { lock: 'coming' } });
    expect(note()).toBeNull();
    await hear(r, { speaker: { lock: 'failed' } });
    expect(text('[data-speaker-note]')).toBe(NOTE_SENTENCES.failed);
    // Not final, and no promise of when: a download that failed is left alone for a while before the next use tries again.
    expect(NOTE_SENTENCES.failed).toContain('tries again later');
  });
});

describe("the view after It's me", () => {
  test('learning again asks for a sentence; every other state reads as before', () => {
    expect(speakerView({ lock: 'learning' }, new Set(), true).status).toBe('Learning your voice — say a sentence');
    expect(speakerView({ lock: 'learning' }, new Set(), false).status).toBe('Learning your voice…');
    expect(speakerView({ lock: 'locked' }, new Set(), true).status).toBe('Locked to your voice');
    expect(speakerView({ lock: 'off' }, new Set(), true).status).toBeNull();
  });
});
