import { afterEach, describe, expect, test } from 'bun:test';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ACK_AFTER_MS, ACK_WORD } from '../../../app/lib/voice-mode/ack.ts';
import { browserAckVoice, registerAck, timeoutClock } from '../../../app/lib/voice-mode/ack-listener.tsx';
import { type PanelSlotProps, voiceModeSlots } from '../../../app/lib/voice-mode/slots.tsx';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import type { StreamSnapshot } from '../../../contract/index.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** V5's wiring: the stream's snapshots and first lines in, the ack word out, through the panel's banner slot. */

let mounted: Mounted | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const off of undo.splice(0)) off();
});

const memory = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};

const rig = (opts: { phone?: boolean; phoneBusy?: boolean; replyMuted?: boolean } = {}) => {
  const modeStore = createVoiceModeStore();
  modeStore.start('f1', 'desk');
  if (opts.replyMuted === true) modeStore.setReplyMuted('f1', true);
  let now = 0;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const sent: string[] = [];
  const phoneSaid: string[] = [];
  const snapshotListeners = new Set<(snapshot: StreamSnapshot) => void>();
  const lineListeners = new Set<(id: number) => void>();
  const sentListeners = new Set<(id: number) => void>();
  const stream = {
    onSnapshot: (fn: (snapshot: StreamSnapshot) => void) => {
      snapshotListeners.add(fn);
      return () => snapshotListeners.delete(fn);
    },
    onFirstLine: (fn: (id: number) => void) => {
      lineListeners.add(fn);
      return () => lineListeners.delete(fn);
    },
    onLineSent: (fn: (id: number) => void) => {
      sentListeners.add(fn);
      return () => sentListeners.delete(fn);
    },
    // Like the real stream: the line is announced as handed over before `speak` returns its id.
    speak: (text: string) => {
      sent.push(text);
      const id = 40 + sent.length;
      for (const fn of sentListeners) fn(id);
      return [{ id, text }];
    },
  };
  undo.push(
    registerAck({
      store: modeStore,
      after: (fn, ms) => {
        const timer = { at: now + ms, fn, live: true };
        timers.push(timer);
        return () => {
          timer.live = false;
        };
      },
      phone: () => ({
        busy: () => opts.phoneBusy === true,
        say: word => {
          phoneSaid.push(word);
          return true;
        },
      }),
    }),
  );
  const settings = new LiveVoiceSettingsStore(memory());
  if (opts.phone === true) settings.update({ replyOnPhone: true });
  const props: PanelSlotProps = {
    ferretId: 'f1',
    machine: 'desk',
    state: 'listening',
    stream: stream as unknown as PanelSlotProps['stream'],
    end: () => undefined,
  };
  const snap = (over: Partial<StreamSnapshot>): StreamSnapshot =>
    ({ v: 2, state: 'listening', nonce: '0'.repeat(16), turn: 1, reply: 'ready', ...over }) as StreamSnapshot;
  const emit = async (snapshot: StreamSnapshot) =>
    interact(() => {
      for (const fn of snapshotListeners) fn(snapshot);
    });
  return {
    modeStore,
    sent,
    phoneSaid,
    snap,
    emit,
    async mountIt() {
      mounted = await mount(
        <LiveVoiceSettingsProvider store={settings}>{ackEntry().render(props)}</LiveVoiceSettingsProvider>,
      );
    },
    handOver: async (id: number) =>
      interact(() => {
        for (const fn of sentListeners) fn(id);
      }),
    line: async (id: number) =>
      interact(() => {
        for (const fn of lineListeners) fn(id);
      }),
    advance: async (ms: number) => {
      now += ms;
      await interact(() => {
        for (const timer of timers) {
          if (timer.live && timer.at <= now) {
            timer.live = false;
            timer.fn();
          }
        }
      });
    },
  };
};
/** Only the ack's own entry: other suites leave their slot entries (the earcons) registered on the page-wide registry. */
const ackEntry = () => {
  const entry = voiceModeSlots.banner.entries().find(each => each.id === 'ack');
  if (entry === undefined) throw new Error('the ack is not registered');
  return entry;
};
const SENT = { turn: 1, outcome: 'sent' as const, sendId: 's:1' };

describe('the ack listener', () => {
  test('machine voice: a send with no line by 1.5 s sends one ack line down the stream', async () => {
    const r = rig();
    await r.mountIt();
    await r.emit(r.snap({}));
    await r.emit(r.snap({ last: SENT }));
    await r.advance(ACK_AFTER_MS);
    expect(r.sent).toEqual([ACK_WORD]);
  });

  test('machine voice: a line that starts first cancels it', async () => {
    const r = rig();
    await r.mountIt();
    await r.emit(r.snap({}));
    await r.emit(r.snap({ last: SENT }));
    await r.advance(1_200);
    await r.line(3);
    await r.advance(1_000);
    expect(r.sent).toEqual([]);
  });

  test('machine voice: a line HANDED to the machine at 1.2 s (no sound yet) cancels it, so "Okay." never queues behind it', async () => {
    const r = rig();
    await r.mountIt();
    await r.emit(r.snap({}));
    await r.emit(r.snap({ last: SENT }));
    await r.advance(1_200);
    await r.handOver(3);
    await r.advance(1_000);
    expect(r.sent).toEqual([]);
  });

  test("machine voice: the ack's own line being handed over does not cancel the next turn's wait", async () => {
    const r = rig();
    await r.mountIt();
    await r.emit(r.snap({}));
    await r.emit(r.snap({ last: SENT }));
    await r.advance(ACK_AFTER_MS);
    expect(r.sent).toEqual([ACK_WORD]);
    await r.emit(r.snap({ last: { turn: 2, outcome: 'sent', sendId: 's:2' } }));
    await r.advance(ACK_AFTER_MS);
    expect(r.sent).toEqual([ACK_WORD, ACK_WORD]);
  });

  test('reply voice MUTED: a slow send says nothing, on the machine voice', async () => {
    const r = rig({ replyMuted: true });
    await r.mountIt();
    await r.emit(r.snap({}));
    await r.emit(r.snap({ last: SENT }));
    await r.advance(ACK_AFTER_MS * 2);
    expect(r.sent).toEqual([]);
  });

  test("reply voice MUTED: a slow send says nothing on the phone's own voice either", async () => {
    const r = rig({ phone: true, replyMuted: true });
    await r.mountIt();
    await r.emit(r.snap({}));
    await r.emit(r.snap({ last: SENT }));
    await r.advance(ACK_AFTER_MS * 2);
    expect(r.phoneSaid).toEqual([]);
  });

  test('un-muting before the time is up lets the ack through (the mute is read when the word is due)', async () => {
    const r = rig({ replyMuted: true });
    await r.mountIt();
    await r.emit(r.snap({}));
    await r.emit(r.snap({ last: SENT }));
    r.modeStore.setReplyMuted('f1', false);
    await r.advance(ACK_AFTER_MS);
    expect(r.sent).toEqual([ACK_WORD]);
  });

  test('a send the stream already showed when it opened is old: no ack', async () => {
    const r = rig();
    await r.mountIt();
    await r.emit(r.snap({ last: SENT }));
    await r.advance(ACK_AFTER_MS * 2);
    expect(r.sent).toEqual([]);
  });

  test('machine voice not ready: nothing is sent', async () => {
    const r = rig();
    await r.mountIt();
    await r.emit(r.snap({ reply: 'loading' }));
    await r.emit(r.snap({ reply: 'loading', last: SENT }));
    await r.advance(ACK_AFTER_MS);
    expect(r.sent).toEqual([]);
  });

  test('machine voice: sound still arriving means a reading is going: no ack', async () => {
    const r = rig();
    await r.mountIt();
    await r.emit(r.snap({}));
    await r.emit(r.snap({ last: SENT, audio: { id: 2, samples: 100, last: false } }));
    await r.advance(ACK_AFTER_MS);
    expect(r.sent).toEqual([]);
  });

  test('the person talking again cancels it', async () => {
    const r = rig();
    await r.mountIt();
    await r.emit(r.snap({}));
    await r.emit(r.snap({ last: SENT }));
    await r.emit(r.snap({ state: 'hearing', last: SENT }));
    await r.advance(ACK_AFTER_MS);
    expect(r.sent).toEqual([]);
  });

  test("phone's own voice: the word is said by the phone, not sent to the machine", async () => {
    const r = rig({ phone: true });
    await r.mountIt();
    await r.emit(r.snap({}));
    await r.emit(r.snap({ last: SENT }));
    await r.advance(ACK_AFTER_MS);
    expect(r.phoneSaid).toEqual([ACK_WORD]);
    expect(r.sent).toEqual([]);
  });

  test("phone's own voice: if the phone is already speaking, no ack", async () => {
    const r = rig({ phone: true, phoneBusy: true });
    await r.mountIt();
    await r.emit(r.snap({}));
    await r.emit(r.snap({ last: SENT }));
    await r.advance(ACK_AFTER_MS);
    expect(r.phoneSaid).toEqual([]);
  });
});

describe('the browser’s own voice and the real clock', () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const keep = { synth: globals.speechSynthesis, utterance: globals.SpeechSynthesisUtterance };
  afterEach(() => {
    globals.speechSynthesis = keep.synth;
    globals.SpeechSynthesisUtterance = keep.utterance;
  });
  const fakeSynth = (state: { speaking: boolean; pending: boolean }) => {
    const spoken: string[] = [];
    globals.SpeechSynthesisUtterance = class {
      onstart = null;
      onend = null;
      onerror = null;
      rate = 1;
      volume = 1;
      lang = '';
      voice = null;
      constructor(readonly text: string) {}
    };
    globals.speechSynthesis = {
      get speaking() {
        return state.speaking;
      },
      get pending() {
        return state.pending;
      },
      getVoices: () => [{ voiceURI: 'local-en', name: 'Local', lang: 'en-US', localService: true, default: true }],
      speak: (utterance: { text: string }) => void spoken.push(utterance.text),
      cancel: () => undefined,
    };
    return spoken;
  };

  test('says the word through the browser when it is quiet, and not while it is speaking or has speech waiting', () => {
    const state = { speaking: false, pending: false };
    const spoken = fakeSynth(state);
    const voice = browserAckVoice();
    expect(voice.busy()).toBe(false);
    expect(voice.say(ACK_WORD)).toBe(true);
    expect(spoken).toEqual([ACK_WORD]);
    state.speaking = true;
    expect(voice.busy()).toBe(true);
    state.speaking = false;
    state.pending = true;
    expect(voice.busy()).toBe(true);
  });

  test('a browser with no speech cannot say it, and counts as busy so nothing is guessed', () => {
    globals.speechSynthesis = undefined;
    const voice = browserAckVoice();
    expect(voice.busy()).toBe(true);
    expect(voice.say(ACK_WORD)).toBe(false);
  });

  test('the real clock runs the call after the time, and a cancelled one never runs', async () => {
    const ran: string[] = [];
    timeoutClock(() => ran.push('kept'), 5);
    timeoutClock(() => ran.push('cancelled'), 5)();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(ran).toEqual(['kept']);
  });
});
