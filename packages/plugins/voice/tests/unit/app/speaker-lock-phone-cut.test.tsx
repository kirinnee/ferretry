import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { type StreamSnapshot } from '../../../contract/index.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { registerSpeakerLock } from '../../../app/features/speaker-lock/speaker-lock.tsx';
import { SPEAKER_ASK_SENTENCE } from '../../../app/features/speaker-lock/speaker-view.ts';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { MicSource, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createSpeechSynthesisSpeaker, type UtteranceLike } from '../../../app/lib/voice-chat/speech-synthesis.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { FakeSynth, FakeUtterance } from '../../support/app/fake-speech.ts';
import { replyUnit } from '../../support/app/stream-wire.ts';

/**
 * THE PHONE'S OWN VOICE NEVER QUOTES THE SPEAKER LOCK'S QUESTION IN A CUT NOTE. When the phone's voice reads "Someone else is
 * talking. Is that you?" and the person cuts it off, the machine must not be told words of that question (it would turn them into a
 * lonely `[cut after: "..."]` turn for the ferret). The page is real, including the TWO real phone speakers it builds over the one
 * `speechSynthesis` (the read-aloud reader's and the live lines' own); only the synth, the machine and the microphone are fakes.
 * The cut of the ferret's own reply read by the phone is the positive control: it must still be told.
 */

let mounted: Mounted | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const off of undo.splice(0)) off();
});

const NONCE = 'ffffffffffffffff';
const REPLY_TEXT = 'The build finished and every single test passed today';

function rig() {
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
  const synth = new FakeSynth();
  const deps = { synth, createUtterance: (text: string): UtteranceLike => new FakeUtterance(text) };
  // As on the page: the reader's speaker and the live lines' speaker are two instances over one `speechSynthesis`.
  const readerSpeaker = createSpeechSynthesisSpeaker(deps);
  const lineSpeaker = createSpeechSynthesisSpeaker(deps);
  const settings = new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined });
  settings.update({ replyOnPhone: true, lockToMyVoice: true }); // the lock's question and mark are drawn only with the lock on
  const store = createVoiceModeStore();
  undo.push(registerSpeakerLock(store));
  const controller = createReadAloud({ speaker: readerSpeaker, language: () => 'en-US' });
  const tree = (
    <LiveVoiceSettingsProvider store={settings}>
      <ReadAloudProvider controller={controller}>
        <VoiceModeSlot
          client={client}
          createMic={() => mic}
          createPlayer={() => player}
          deviceSpeaker={() => lineSpeaker}
          fallback={<textarea data-composer="" />}
          ferretId="ferret-1"
          store={store}
          turn={{ state: 'your-turn', live: true }}
        />
      </ReadAloudProvider>
    </LiveVoiceSettingsProvider>
  );
  return { store, tree, sent, synth, controller, listeners: () => listeners };
}

const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 0)));
async function begin(r: ReturnType<typeof rig>): Promise<void> {
  mounted = await mount(r.tree);
  await interact(() => r.store.start('ferret-1', 'desk'));
  await interact(() => r.listeners().onOpen?.());
  await settle();
}
const hear = (r: ReturnType<typeof rig>, patch: Partial<StreamSnapshot> = {}) =>
  interact(() => r.listeners().onFrame?.(replyUnit({ nonce: NONCE, reply: 'ready', ...patch })));

/** The text cuts the page told the machine (the words of a hush frame that carries what was heard). */
const textCuts = (r: ReturnType<typeof rig>): { heard: string; notHeard: string }[] =>
  r.sent
    .filter((one): one is string => typeof one === 'string' && one.trimStart().startsWith('{'))
    .map(one => JSON.parse(one) as { t?: string; cut?: { heard?: string; notHeard?: string } })
    .filter(one => one.t === 'hush' && typeof one.cut?.notHeard === 'string')
    .map(one => one.cut as { heard: string; notHeard: string });

describe("the phone's voice reads the speaker lock's question and the person cuts it", () => {
  test('no cut naming the question reaches the machine', async () => {
    const r = rig();
    await begin(r);
    await hear(r, { speaker: { lock: 'locked', ask: 0 } });
    // The question is being said (its first words heard), then the person stops the phone's voice.
    expect(r.synth.queue.map(one => (one as FakeUtterance).text)).toEqual([SPEAKER_ASK_SENTENCE]);
    r.synth.start();
    r.synth.boundary(8);
    await interact(() => r.store.setReplyMuted('ferret-1', true));
    await settle();
    expect(textCuts(r)).toEqual([]);
  });

  test("a cut of the ferret's own reply read by the phone is still told, in the reply's words", async () => {
    const r = rig();
    await begin(r);
    await hear(r);
    await interact(() => r.controller.read('reply-1', REPLY_TEXT));
    r.synth.start();
    r.synth.boundary(10);
    await interact(() => r.store.setReplyMuted('ferret-1', true));
    await settle();
    const cuts = textCuts(r);
    expect(cuts).toHaveLength(1);
    expect(cuts[0]?.heard).toContain('build');
    expect(cuts[0]?.notHeard).toContain('finished');
    expect(JSON.stringify(cuts)).not.toContain('Someone else');
  });
});
