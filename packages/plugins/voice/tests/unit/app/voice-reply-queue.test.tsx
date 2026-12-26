import { afterEach, describe, expect, test } from 'bun:test';
import type { ConversationAboveComposerProps, ConversationRowEntry } from '@ferretry/plugin-conversation/contract';
import type { ReactElement } from 'react';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { LiveLine, LiveSink } from '../../../app/lib/voice-mode/live-lines.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { createReadAloud, type ReadAloudController } from '../../../app/lib/voice-chat/read-aloud.ts';
import { voiceSurfaces } from '../../../app/surfaces.tsx';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * EVERY AGENT VOICE BLOCK IS SPOKEN, IN ORDER, ONCE (owner call 2026-12-20: "even if it sends a voice block back, it doesn't speak
 * it"): the daemon logged `voice.stream.hush cut:false dropped 1-3` ~0.6 s after each of his next messages, which was the page
 * hushing the unspoken lines of the reply before it as his message landed. Only the owner cutting in, or a stop, interrupts.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const AT = Date.UTC(2026, 11, 20, 22, 0, 0);
const iso = (ms: number): string => new Date(AT + ms).toISOString();
const row = (id: string, kind: ConversationRowEntry['kind'], text: string, ms: number): ConversationRowEntry => ({
  id,
  kind,
  text,
  at: AT + ms,
});
const props = (rows: readonly ConversationRowEntry[], at = 1_000): ConversationAboveComposerProps => ({
  rows,
  turn: { state: 'working', at: iso(at), live: true },
  needsInput: {},
  sends: [],
});

function rig() {
  const store = new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined });
  const said: LiveLine[] = [];
  const quiets: number[] = [];
  const stops: (string | undefined)[] = [];
  const speaker: SpeakerPort = {
    supported: true,
    voices: () => [],
    unlock: () => undefined,
    speak: () => undefined,
    stop: reason => void stops.push(reason),
  };
  const controller: ReadAloudController = createReadAloud({ speaker, language: () => 'en-US' });
  const { AutoReadPanel, voiceMode } = voiceSurfaces({ call: async () => ({}) } as never);
  const sink: LiveSink = {
    say: line => {
      said.push(line);
      return true;
    },
    outdate: () => undefined,
    quiet: () => void quiets.push(1),
  };
  const tree = (panel: ConversationAboveComposerProps): ReactElement => (
    <LiveVoiceSettingsProvider store={store}>
      <ReadAloudProvider controller={controller}>
        <AutoReadPanel subject="ferret-1" {...panel} />
      </ReadAloudProvider>
    </LiveVoiceSettingsProvider>
  );
  return { said, quiets, stops, controller, voiceMode, sink, tree };
}

describe('the person’s next message stops what the voice still had to say (owner 2026-12-24, replaces 2026-12-20)', () => {
  test('a new message from the person hushes the live lines of the turn before it once (a plain hush), and its own line follows', async () => {
    const r = rig();
    await interact(() => r.voiceMode.start('ferret-1', 'desk'));
    r.voiceMode.attachLive('ferret-1', r.sink);
    const asked = row('u1', 'user', '(voice) check the build', 0);
    mounted = await mount(r.tree(props([asked])));
    await mounted.render(r.tree(props([asked, row('a1', 'assistant', '<voice>On it.</voice>', 2_000)], 2_000)));
    expect(r.said.map(line => line.text)).toEqual(['On it.']);
    // His next message lands while that line is still queued behind the machine's voice.
    await mounted.render(
      r.tree(
        props(
          [
            asked,
            row('a1', 'assistant', '<voice>On it.</voice>', 2_000),
            row('u2', 'user', '(voice) and the tests', 5_000),
            row('a2', 'assistant', '<voice>Both.</voice>', 6_000),
          ],
          6_000,
        ),
      ),
    );
    expect(r.quiets).toEqual([1]);
    expect(r.said.map(line => line.text)).toEqual(['On it.', 'Both.']);
  });

  test('a reading with nothing to say does not cut the machine voice off the one before it', async () => {
    const machine: SpeakerPort & { stops: (string | undefined)[] } = {
      supported: true,
      voices: () => [],
      unlock: () => undefined,
      speak: () => undefined,
      stop: reason => void machine.stops.push(reason),
      stops: [],
    };
    const controller = createReadAloud({ speaker: { ...machine, supported: false }, language: () => 'en-US' });
    controller.attach(machine);
    machine.stops.length = 0;
    controller.read('a1', 'Here is the plan.');
    expect(controller.getState().status).toBe('reading');
    // A later reply that has nothing speakable is read as nothing: the voice is not stopped for it.
    controller.read('a2', '   ');
    expect(machine.stops).toHaveLength(0);
  });
});
