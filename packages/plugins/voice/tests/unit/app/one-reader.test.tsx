import { afterEach, describe, expect, test } from 'bun:test';
import type { ConversationAboveComposerProps, ConversationRowEntry } from '@ferretry/plugin-conversation/contract';
import type { ReactElement } from 'react';
import { takeSeat, isReader } from '../../../app/features/call/one-reader.ts';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { LiveLine, LiveSink } from '../../../app/lib/voice-mode/live-lines.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { createReadAloud, type ReadAloudController } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createSpeechSynthesisSpeaker } from '../../../app/lib/voice-chat/speech-synthesis.ts';
import { voiceSurfaces } from '../../../app/surfaces.tsx';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { FakeSynth, FakeUtterance, voice } from '../../support/app/fake-speech.ts';
import { pageClock } from '../../support/app/page-clock.ts';

const { wait: clockWait } = pageClock();

/**
 * ONE READER PER FERRET, WHATEVER IS MOUNTED. A chat under an opened agenda item and the item's own message box are two chats of the
 * SAME ferret: "Read replies aloud" is then mounted twice, and only the first one mounted reads and draws its chip.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const AT = Date.UTC(2026, 11, 25, 22, 0, 0);
const iso = (ms: number): string => new Date(AT + ms).toISOString();
const row = (id: string, kind: ConversationRowEntry['kind'], text: string, ms: number): ConversationRowEntry => ({
  id,
  kind,
  text,
  at: AT + ms,
});
const asked = row('u1', 'user', 'fix it', 0);
const props = (rows: readonly ConversationRowEntry[], state: 'working' | 'your-turn', at: number) => ({
  rows,
  turn: { state, at: iso(at), live: true },
  needsInput: {},
  sends: [],
});
const finished = (rows: readonly ConversationRowEntry[], at = 10_000): ConversationAboveComposerProps =>
  props(rows, 'your-turn', at);
const working = (rows: readonly ConversationRowEntry[]): ConversationAboveComposerProps =>
  props(rows, 'working', 1_000);

function rig() {
  const synth = new FakeSynth([voice('Samantha', 'en-US', { isDefault: true })]);
  const speaker = createSpeechSynthesisSpeaker({ synth, createUtterance: text => new FakeUtterance(text) });
  const controller: ReadAloudController = createReadAloud({ speaker, language: () => 'en-US' });
  const store = new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined });
  store.update({ autoRead: true });
  const { AutoReadPanel, voiceMode } = voiceSurfaces({ call: async () => ({}) } as never);
  const said: LiveLine[] = [];
  const sink: LiveSink = {
    say: line => {
      said.push(line);
      return true;
    },
    outdate: () => undefined,
    quiet: () => undefined,
  };
  return { synth, controller, store, AutoReadPanel, voiceMode, said, sink };
}
type Rig = ReturnType<typeof rig>;

interface Chat {
  /** Which ferret this mounted chat is of, and its key (two chats may be of one ferret). */
  readonly key: string;
  readonly subject: string;
  readonly panel: ConversationAboveComposerProps;
}

/** The chats mounted now, in mount order. */
const tree = (r: Rig, chats: readonly Chat[]): ReactElement => (
  <LiveVoiceSettingsProvider store={r.store}>
    <ReadAloudProvider controller={r.controller}>
      {chats.map(chat => (
        <div data-chat={chat.key} key={chat.key}>
          <r.AutoReadPanel subject={chat.subject} {...chat.panel} />
        </div>
      ))}
    </ReadAloudProvider>
  </LiveVoiceSettingsProvider>
);
const chips = (): number => document.querySelectorAll('[data-auto-read]').length;
const settle = async (ms = 560): Promise<void> => {
  await clockWait(ms);
};
const said = (r: Rig): string => r.controller.getState().segments.join(' ');

describe('two chats of the same ferret', () => {
  test('one reply is read ONCE, with ONE chip, whichever chat is first', async () => {
    const r = rig();
    const idle = [
      { key: 'under', subject: 'ferret-1', panel: working([asked]) },
      { key: 'box', subject: 'ferret-1', panel: working([asked]) },
    ];
    mounted = await mount(tree(r, idle));
    const reply = [asked, row('a1', 'assistant', 'The fix is in.', 9_000)];
    await mounted.render(
      tree(
        r,
        idle.map(chat => ({ ...chat, panel: finished(reply) })),
      ),
    );
    await settle();
    expect(r.synth.spoken).toHaveLength(1);
    expect(said(r)).toBe('The fix is in.');
    // One reading, two Stop buttons (one per chat in view): the second is the same reading's (changed 2026-12-26: it used to draw nothing).
    expect(chips()).toBe(2);
  });

  test('the second (silent) chat shows the Stop only while the first reads, and a press there stops the ONE reading', async () => {
    const r = rig();
    const both = (panel: ConversationAboveComposerProps): Chat[] => [
      { key: 'under', subject: 'ferret-1', panel },
      { key: 'box', subject: 'ferret-1', panel },
    ];
    mounted = await mount(tree(r, both(working([asked]))));
    expect(chips()).toBe(0);
    await mounted.render(tree(r, both(finished([asked, row('a1', 'assistant', 'The fix is in.', 9_000)]))));
    await settle();
    expect(r.controller.getState().status).toBe('reading');
    const stopIn = (key: string): HTMLButtonElement | null =>
      document.querySelector<HTMLButtonElement>(`[data-chat="${key}"] [data-auto-read] button`);
    expect(stopIn('under')).not.toBeNull();
    expect(stopIn('box')).not.toBeNull();
    await interact(() => stopIn('box')?.click());
    expect(r.controller.getState().status).toBe('stopped');
    expect(r.synth.spoken).toHaveLength(1);
    // Nothing reads and nothing is shown any more, in either chat.
    await settle();
    expect(chips()).toBe(0);
  });

  test('a chat of ANOTHER ferret shows nothing of this ferret’s reading', async () => {
    const r = rig();
    const chats = (panel: ConversationAboveComposerProps): Chat[] => [
      { key: 'one', subject: 'ferret-1', panel },
      { key: 'two', subject: 'ferret-2', panel: working([asked]) },
    ];
    mounted = await mount(tree(r, chats(working([asked]))));
    await mounted.render(tree(r, chats(finished([asked, row('a1', 'assistant', 'The fix is in.', 9_000)]))));
    await settle();
    expect(document.querySelectorAll('[data-chat="two"] [data-auto-read]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-chat="one"] [data-auto-read]')).toHaveLength(1);
  });

  test('the first one goes: the second reads the NEXT reply, and not the last one again', async () => {
    const r = rig();
    const both = (panel: ConversationAboveComposerProps): Chat[] => [
      { key: 'under', subject: 'ferret-1', panel },
      { key: 'box', subject: 'ferret-1', panel },
    ];
    mounted = await mount(tree(r, both(working([asked]))));
    const first = [asked, row('a1', 'assistant', 'The fix is in.', 9_000)];
    await mounted.render(tree(r, both(finished(first))));
    await settle();
    expect(r.synth.spoken).toHaveLength(1);
    await interact(() => r.controller.stop());
    // The chat under the item goes: the box is the reader now, and starts from the rows of this moment.
    await mounted.render(tree(r, both(finished(first)).slice(1)));
    await settle();
    expect(r.synth.spoken).toHaveLength(1);
    // The next turn and its reply: read once, by the one that is left.
    const next = [...first, row('u2', 'user', 'and the tests', 20_000)];
    await mounted.render(tree(r, [{ key: 'box', subject: 'ferret-1', panel: props(next, 'working', 21_000) }]));
    const second = [...next, row('a2', 'assistant', 'Tests pass.', 29_000)];
    await mounted.render(tree(r, [{ key: 'box', subject: 'ferret-1', panel: finished(second, 30_000) }]));
    await settle();
    expect(r.synth.spoken).toHaveLength(2);
    expect(said(r)).toBe('Tests pass.');
  });

  test('a second chat that mounts later is silent, and takes over only when the first leaves', () => {
    const leaveFirst = takeSeat('ferret-seat', 1);
    const leaveSecond = takeSeat('ferret-seat', 2);
    expect(isReader('ferret-seat', 1)).toBe(true);
    expect(isReader('ferret-seat', 2)).toBe(false);
    leaveFirst();
    expect(isReader('ferret-seat', 2)).toBe(true);
    leaveSecond();
    expect(isReader('ferret-seat', 2)).toBe(false);
  });

  test('voice mode: the live lines of one reply are handed over once, not once per mounted chat', async () => {
    const r = rig();
    await interact(() => r.voiceMode.start('ferret-1', 'desk'));
    r.voiceMode.attachLive('ferret-1', r.sink);
    const both = (panel: ConversationAboveComposerProps): Chat[] => [
      { key: 'under', subject: 'ferret-1', panel },
      { key: 'box', subject: 'ferret-1', panel },
    ];
    mounted = await mount(tree(r, both(working([asked]))));
    const rows = [asked, row('a1', 'assistant', '<voice>On it.</voice>', 2_000)];
    await mounted.render(tree(r, both(working(rows))));
    expect(r.said.map(line => line.text)).toEqual(['On it.']);
  });
});

describe('a chat of ANOTHER ferret over it', () => {
  test('its own seat is its own: what the chat below is saying is not cut off by its box being mounted or its turn working', async () => {
    const r = rig();
    const below = (panel: ConversationAboveComposerProps): Chat => ({ key: 'a', subject: 'ferret-1', panel });
    const over = (panel: ConversationAboveComposerProps): Chat => ({ key: 'b', subject: 'ferret-2', panel });
    mounted = await mount(tree(r, [below(working([asked]))]));
    await mounted.render(tree(r, [below(finished([asked, row('a1', 'assistant', 'The fix is in.', 9_000)]))]));
    await settle();
    expect(r.controller.getState().status).toBe('reading');
    // The item of another ferret opens over it, and its turn starts working: the chat below goes on.
    await mounted.render(
      tree(r, [below(finished([asked, row('a1', 'assistant', 'The fix is in.', 9_000)])), over(working([asked]))]),
    );
    await settle();
    expect(r.controller.getState().status).toBe('reading');
    expect(r.controller.getState().key).toBe('a1');
    expect(r.synth.spoken).toHaveLength(1);
  });
});
