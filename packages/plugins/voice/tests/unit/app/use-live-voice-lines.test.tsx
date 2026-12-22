import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { type AutoReadInput, useAutoRead } from '../../../app/hooks/use-auto-read.ts';
import { useLiveVoiceLines } from '../../../app/hooks/use-live-voice-lines.ts';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { createLiveLines, type LiveLine, type LiveSink } from '../../../app/lib/voice-mode/live-lines.ts';
import type { SpeechLineEvent } from '../../../app/lib/stream/voice-stream.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { createReadAloud, type ReadAloudController } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { PickerRow } from '../../../app/lib/voice-chat/reply-picker.ts';
import { createSpeechSynthesisSpeaker } from '../../../app/lib/voice-chat/speech-synthesis.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { FakeSynth, FakeUtterance, voice } from '../../support/app/fake-speech.ts';
import { pageClock } from '../../support/app/page-clock.ts';

const { wait: clockWait } = pageClock();

/**
 * The page's half of V4, as `surfaces.tsx` joins it: the live lines of a streaming reply go to the machine's voice as the ferret
 * closes them, history is never said, and the reading at the end of the turn (Auto-read, forced on while voice mode is on) says
 * only what the machine's voice did not already take.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const AT = Date.UTC(2026, 10, 26, 3, 0, 0);
const iso = (ms: number): string => new Date(AT + ms).toISOString();
const person = (id: string): PickerRow => ({ id, kind: 'user', text: '(voice) check the build', at: AT });
const ferret = (text: string, id = 'a1'): PickerRow => ({ id, kind: 'assistant', text, at: AT + 5_000 });
/** The ferret used a tool: whatever it said before was narration, not the end of the turn. */
const tool = (id = 't1'): PickerRow => ({ id, kind: 'tool', text: 'ran a command', at: AT + 6_000 });

interface Page {
  readonly rows: readonly PickerRow[];
  readonly turn: 'working' | 'your-turn';
  readonly at: number;
  readonly active?: boolean;
  readonly visible?: boolean;
  /** The rows are the daemon's live word (absent: yes). `false` is the transcript reconnecting. */
  readonly live?: boolean;
}

/** The machine voice, for real: the panel's own queue over a fake stream that records what it was asked to speak and to take back. */
function realSink() {
  const spoken: { id: number; text: string }[] = [];
  const dropped: number[] = [];
  let next = 0;
  const live = createLiveLines({
    stream: () => ({
      speak: text => {
        const id = next;
        next += 1;
        spoken.push({ id, text });
        return [{ id, text }];
      },
      drop: ids => void dropped.push(...ids),
      interrupt: () => undefined,
      hush: () => undefined,
    }),
    replyState: () => 'ready',
    player: { remainingMs: () => 0 },
    every: () => () => undefined,
  });
  return {
    sink: live as LiveSink,
    spoken,
    dropped,
    /** A line's sound as the stream reports it. */
    heard: (id: number, event: SpeechLineEvent['event'], code?: string) =>
      live.onSpeech(code === undefined ? { id, event } : { id, event, code }),
  };
}

function rig(
  options: { sink?: 'takes' | 'refuses' | 'none' | 'real'; speakProgress?: boolean; settleMs?: number } = {},
) {
  const synth = new FakeSynth([voice('Samantha', 'en-US', { isDefault: true })]);
  const speaker = createSpeechSynthesisSpeaker({ synth, createUtterance: text => new FakeUtterance(text) });
  const controller: ReadAloudController = createReadAloud({ speaker, language: () => 'en-US' });
  const settings = new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined });
  const said: LiveLine[] = [];
  const quieted: number[] = [];
  const cutListeners = new Set<() => void>();
  const machine = realSink();
  const sink: LiveSink | undefined =
    options.sink === 'none'
      ? undefined
      : options.sink === 'real'
        ? machine.sink
        : {
            say: line => {
              if (options.sink === 'refuses') return false;
              said.push(line);
              return true;
            },
            outdate: () => undefined,
            quiet: () => void quieted.push(1),
          };
  function Probe({ page }: { readonly page: Page }) {
    const lines = useLiveVoiceLines({
      active: page.active ?? true,
      rows: page.rows,
      live: page.live ?? true,
      visible: page.visible ?? true,
      ...(options.speakProgress === undefined
        ? {}
        : { speakProgress: options.speakProgress, working: page.turn === 'working', turnAt: iso(page.at) }),
      ...(options.settleMs === undefined ? {} : { settleMs: options.settleMs }),
      sink: () => sink,
      onCut: listener => {
        cutListeners.add(listener);
        return () => void cutListeners.delete(listener);
      },
    });
    useAutoRead({
      scope: 'd/s',
      entries: page.rows,
      authoritative: true,
      forced: page.active ?? true,
      unsaid: lines.unsaid,
      turn: page.turn,
      turnStateAt: iso(page.at),
      question: null,
      sends: [],
    } satisfies AutoReadInput);
    return null;
  }
  const tree = (page: Page): ReactElement => (
    <LiveVoiceSettingsProvider store={settings}>
      <ReadAloudProvider controller={controller}>
        <Probe page={page} />
      </ReadAloudProvider>
    </LiveVoiceSettingsProvider>
  );
  return {
    synth,
    said,
    quieted,
    /** The person cuts the voice off (talking over it, typing, muting it). */
    cut: () => {
      for (const listener of [...cutListeners]) listener();
    },
    tree,
    controller,
    machine,
  };
}

const settle = async (ms = 600): Promise<void> => {
  await clockWait(ms);
};

/** A turn the page sees from its start: working, lines closing one by one, then your-turn. */
const START: Page = { rows: [person('u0')], turn: 'your-turn', at: -1_000 };

describe('the person cutting the voice off (round 9)', () => {
  test('the rest of the interrupted turn is never said, live or at its end, and the next turn starts clean', async () => {
    const r = rig();
    mounted = await mount(r.tree(START));
    const ask = person('u1');
    // The reply grows as a draft (`draft:<id>`, never final); the transcript's own message covers it when it is finished.
    const grow = (text: string): PickerRow => ({ ...ferret(text), id: 'draft:d1' });
    const working = (text: string): Page => ({ rows: [person('u0'), ask, grow(text)], turn: 'working', at: 1_000 });
    await mounted.render(r.tree(working('<voice>On it.</voice>')));
    await interact(async () => r.cut());
    // The ferret writes on and finishes: a later line, and the end of the turn with a line nobody said.
    await mounted.render(r.tree(working('<voice>On it.</voice>\n\n<voice>Found the bug.</voice>')));
    await mounted.render(
      r.tree({
        rows: [person('u0'), ask, ferret('<voice>On it.</voice>\n\n<voice>Found the bug.</voice>')],
        turn: 'your-turn',
        at: 10_000,
      }),
    );
    await settle();
    expect(r.said.map(line => line.text)).toEqual(['On it.']);
    expect(r.synth.spoken).toHaveLength(0);
    // The person's next message starts the next turn, which is said as usual.
    const next = person('u2');
    await mounted.render(
      r.tree({
        rows: [person('u0'), ask, ferret('<voice>On it.</voice>'), next, ferret('<voice>Fresh.</voice>', 'a2')],
        turn: 'working',
        at: 20_000,
      }),
    );
    expect(r.said.map(line => line.text)).toEqual(['On it.', 'Fresh.']);
  });

  test('a new message from the person stops nothing: the turn before keeps its place in the queue, then the new turn’s lines follow', async () => {
    const r = rig({ sink: 'real' });
    mounted = await mount(r.tree(START));
    const ask = person('u1');
    const first = ferret('<voice>On it.</voice>\n\n<voice>Checking the build.</voice>');
    await mounted.render(r.tree({ rows: [person('u0'), ask, first], turn: 'working', at: 1_000 }));
    // Nothing has played yet (the machine is still making the first line) when the person's next message arrives.
    const next = person('u2');
    await mounted.render(
      r.tree({
        rows: [person('u0'), ask, first, next, ferret('<voice>Next one.</voice>', 'a2')],
        turn: 'working',
        at: 20_000,
      }),
    );
    // The owner's call 2026-12-20: nothing the turn before still had to say was hushed or taken back for it.
    expect(r.machine.spoken.map(line => line.text)).toEqual(['On it.', 'Checking the build.', 'Next one.']);
    expect(r.machine.dropped).toEqual([]);
    expect(r.quieted).toHaveLength(0);
  });

  test('a reply that was a draft: its closed lines are said from the draft, and the transcript message that lands says the unclosed rest once, at once', async () => {
    const r = rig({ sink: 'real' });
    mounted = await mount(r.tree(START));
    const ask = person('u1');
    const spoken = () => r.machine.spoken.map(line => line.text);
    const draft = (text: string): PickerRow => ({ id: 'draft:d1', kind: 'assistant', text, at: AT + 5_000 });
    await mounted.render(
      r.tree({
        rows: [person('u0'), ask, draft('<voice>On it.</voice>\n\n<voice>Give me about')],
        turn: 'working',
        at: 1_000,
      }),
    );
    expect(spoken()).toEqual(['On it.']);
    // The draft is replaced by the transcript's message: the block it never closed is its spoken answer, said now, with nothing after it.
    const landed: PickerRow = {
      id: 'a1',
      kind: 'assistant',
      text: '<voice>On it.</voice>\n\n<voice>Give me about a minute.',
      at: AT + 5_000,
      speechId: 'draft:d1',
    };
    await mounted.render(r.tree({ rows: [person('u0'), ask, landed], turn: 'working', at: 1_000 }));
    expect(spoken()).toEqual(['On it.', 'Give me about a minute.']);
    // The turn ends: nothing is owed, so nothing is read again.
    await mounted.render(r.tree({ rows: [person('u0'), ask, landed], turn: 'your-turn', at: 9_000 }));
    expect(spoken()).toEqual(['On it.', 'Give me about a minute.']);
  });

  test('voice mode turned on mid-reply speaks nothing of the reply on screen (nor its plain text) at its end; the next NEW voice block is spoken once', async () => {
    const r = rig();
    const ask = person('u1');
    const onScreen = ferret('Looking at the build.\n\n<voice>Old line.</voice>\n\nMore plain text.');
    // The reply is under way with voice mode OFF; it is switched on in the middle of it.
    mounted = await mount(r.tree({ rows: [person('u0'), ask, onScreen], turn: 'working', at: 1_000, active: false }));
    await mounted.render(r.tree({ rows: [person('u0'), ask, onScreen], turn: 'working', at: 1_000 }));
    // The turn ends: nothing of the old reply is said live, and the end-of-turn reading reads none of it either.
    await mounted.render(r.tree({ rows: [person('u0'), ask, onScreen], turn: 'your-turn', at: 9_000 }));
    await clockWait(700);
    expect(r.said).toHaveLength(0);
    expect(r.synth.spoken).toHaveLength(0);
    // The next new block is spoken, once.
    const next = person('u2');
    const fresh = ferret('<voice>New block.</voice>', 'a2');
    await mounted.render(r.tree({ rows: [person('u0'), ask, onScreen, next, fresh], turn: 'working', at: 12_000 }));
    expect(r.said.map(line => line.text)).toEqual(['New block.']);
  });

  test('lines the turn before still held (Speak progress off) are said when the next message begins a new turn, never dropped', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const ask = person('u1');
    const answer = ferret('<voice>On it.</voice>\n\n<voice>All green.</voice>');
    await mounted.render(r.tree({ rows: [person('u0'), ask, answer], turn: 'working', at: 1_000 }));
    // The opener is said; the answer is held until the turn ends.
    expect(r.said.map(line => line.text)).toEqual(['On it.']);
    await mounted.render(r.tree({ rows: [person('u0'), ask, answer, person('u2')], turn: 'working', at: 2_000 }));
    expect(r.said.map(line => line.text)).toEqual(['On it.', 'All green.']);
  });
});

describe('live voice lines on the page', () => {
  test('lines the ferret closes while it works are handed to the machine voice, first then progress then result; history is not', async () => {
    const r = rig();
    const history: Page = { ...START, rows: [person('u0'), { ...ferret('<voice>Old news.</voice>'), id: 'a0' }] };
    mounted = await mount(r.tree(history));
    const ask = person('u1');
    // The reply grows as a draft (`draft:<id>`, never final); the transcript's own message covers it once it is finished.
    const grow = (text: string): PickerRow => ({ ...ferret(text), id: 'draft:d1' });
    const working = (text: string): Page => ({ rows: [person('u0'), ask, grow(text)], turn: 'working', at: 1_000 });
    await mounted.render(r.tree(working('<voice>On it.</voice>')));
    await mounted.render(r.tree(working('<voice>On it.</voice>\n\nRan it.\n\n<voice>Tests are running.</voice>')));
    // A line still being written is not said.
    await mounted.render(
      r.tree(working('<voice>On it.</voice>\n\n<voice>Tests are running.</voice>\n\n<voice>All gre')),
    );
    expect(r.said.map(({ id: _id, ...line }) => line)).toEqual([
      { text: 'On it.', kind: 'first' },
      { text: 'Tests are running.', kind: 'line' },
    ]);
    const done = '<voice>On it.</voice>\n\n<voice>Tests are running.</voice>\n\n<voice>All green.</voice>';
    const landed = { ...ferret(done), speechId: 'draft:d1' };
    await mounted.render(r.tree({ rows: [person('u0'), ask, landed], turn: 'your-turn', at: 10_000 }));
    expect(r.said.map(({ id: _id, ...line }) => line).at(-1)).toEqual({ text: 'All green.', kind: 'line' });
  });

  test('the reading at the end of the turn does not say what the machine voice already said', async () => {
    const r = rig();
    mounted = await mount(r.tree(START));
    const ask = person('u1');
    const text = '<voice>On it.</voice>\n\n<voice>All green.</voice>';
    await mounted.render(
      r.tree({ rows: [person('u0'), ask, ferret('<voice>On it.</voice>')], turn: 'working', at: 1_000 }),
    );
    await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'working', at: 1_000 }));
    await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'your-turn', at: 10_000 }));
    await settle();
    expect(r.said.map(line => line.text)).toEqual(['On it.', 'All green.']);
    expect(r.synth.spoken).toHaveLength(0);
  });

  test('the tab going to the background quiets the machine voice once; coming back or voice mode off does not', async () => {
    const r = rig();
    mounted = await mount(r.tree(START));
    const ask = person('u1');
    const page = (visible: boolean, active = true): Page => ({
      rows: [person('u0'), ask, ferret('<voice>On it.</voice>')],
      turn: 'working',
      at: 1_000,
      visible,
      active,
    });
    await mounted.render(r.tree(page(true)));
    expect(r.quieted).toHaveLength(0);
    await mounted.render(r.tree(page(false)));
    expect(r.quieted).toHaveLength(1);
    await mounted.render(r.tree(page(true)));
    expect(r.quieted).toHaveLength(1);
    // Voice mode off while hidden: nothing of voice mode is there to quiet.
    await mounted.render(r.tree(page(false, false)));
    expect(r.quieted).toHaveLength(1);
  });

  // V4 never throws away the answer: only a line the ferret is KNOWN to have worked past is progress.
  describe('the machine voice, with its real queue', () => {
    const SPOKEN = (r: ReturnType<typeof rig>) => r.machine.spoken.map(line => line.text);

    test('the two lines of a result that closed while the turn still said "working" are both said', async () => {
      const r = rig({ sink: 'real' });
      mounted = await mount(r.tree(START));
      const ask = person('u1');
      await mounted.render(
        r.tree({ rows: [person('u0'), ask, ferret('<voice>On it.</voice>')], turn: 'working', at: 1_000 }),
      );
      // The result: two lines in ONE message, read before the turn's state flips to your-turn.
      const result = '<voice>On it.</voice>\n\n<voice>Tests passed.</voice>\n\n<voice>Nothing else to do.</voice>';
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(result)], turn: 'working', at: 1_000 }));
      expect(SPOKEN(r)).toEqual(['On it.', 'Tests passed.', 'Nothing else to do.']);
      expect(r.machine.dropped).toEqual([]);
    });

    test('a single tagged result is not dropped when the next turn begins before it plays', async () => {
      const r = rig({ sink: 'real' });
      mounted = await mount(r.tree(START));
      const ask = person('u1');
      await mounted.render(
        r.tree({ rows: [person('u0'), ask, ferret('<voice>On it.</voice>')], turn: 'working', at: 1_000 }),
      );
      const result = ferret('<voice>On it.</voice>\n\n<voice>All green.</voice>');
      await mounted.render(r.tree({ rows: [person('u0'), ask, result], turn: 'working', at: 1_000 }));
      // Nothing has played yet; the person asks the next thing and the ferret answers it at once.
      const next = person('u2');
      await mounted.render(
        r.tree({
          rows: [person('u0'), ask, result, next, ferret('<voice>Next one.</voice>', 'a2')],
          turn: 'working',
          at: 20_000,
        }),
      );
      expect(SPOKEN(r)).toEqual(['On it.', 'All green.', 'Next one.']);
      expect(r.machine.dropped).toEqual([]);
    });

    test('narration the ferret worked past IS dropped when a newer line arrives and nobody has heard it', async () => {
      const r = rig({ sink: 'real' });
      mounted = await mount(r.tree(START));
      const ask = person('u1');
      const first = ferret('<voice>On it.</voice>');
      await mounted.render(r.tree({ rows: [person('u0'), ask, first], turn: 'working', at: 1_000 }));
      const stepA = ferret('<voice>Reading the logs.</voice>', 'a2');
      await mounted.render(r.tree({ rows: [person('u0'), ask, first, stepA], turn: 'working', at: 1_000 }));
      // Not known to be progress yet: the turn may end on it.
      expect(r.machine.dropped).toEqual([]);
      const rows = [person('u0'), ask, first, stepA, tool(), ferret('<voice>Found the cause.</voice>', 'a3')];
      await mounted.render(r.tree({ rows, turn: 'working', at: 1_000 }));
      expect(SPOKEN(r)).toEqual(['On it.', 'Reading the logs.', 'Found the cause.']);
      expect(r.machine.dropped).toEqual([1]);
    });

    test('a line the machine failed to make is still read at the end of the turn', async () => {
      const r = rig({ sink: 'real' });
      mounted = await mount(r.tree(START));
      const ask = person('u1');
      const text = '<voice>Build is green.</voice>';
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'working', at: 1_000 }));
      r.machine.heard(0, 'failed', 'reply_voice_absent');
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'your-turn', at: 10_000 }));
      await settle();
      expect(r.synth.spoken.map(each => each.text).join(' ')).toContain('Build is green');
    });

    test('a line the machine REFUSED or choked on (queue_full, reply_voice_failed) is still read by the end-of-turn reading: never silence', async () => {
      for (const code of ['queue_full', 'reply_voice_failed']) {
        const r = rig({ sink: 'real' });
        mounted = await mount(r.tree(START));
        const ask = person('u1');
        const text = '<voice>Build is green.</voice>';
        await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'working', at: 1_000 }));
        r.machine.heard(0, 'failed', code);
        await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'your-turn', at: 10_000 }));
        await settle();
        // The reading's own voice says it (in voice mode the session's one voice, the machine's: the phone never takes a refusal).
        expect(r.synth.spoken.map(each => each.text).join(' ')).toContain('Build is green');
        await mounted.unmount();
        mounted = null;
      }
    });

    test('a result that opens with the sentence a progress line said is not dropped with it: only the progress line is', async () => {
      const r = rig({ sink: 'real' });
      mounted = await mount(r.tree(START));
      const ask = person('u1');
      const first = ferret('<voice>I will check the release.</voice>');
      await mounted.render(r.tree({ rows: [person('u0'), ask, first], turn: 'working', at: 1_000 }));
      const progress = ferret('<voice>The build passed.</voice>', 'a2');
      await mounted.render(r.tree({ rows: [person('u0'), ask, first, progress], turn: 'working', at: 1_000 }));
      const result = ferret('<voice>The build passed.</voice>\n\n<voice>The release is ready.</voice>', 'a3');
      await mounted.render(
        r.tree({ rows: [person('u0'), ask, first, progress, tool(), result], turn: 'working', at: 1_000 }),
      );
      expect(SPOKEN(r)).toEqual([
        'I will check the release.',
        'The build passed.',
        'The build passed.',
        'The release is ready.',
      ]);
      // Line ids 0 and 1 are the first line and the progress line; the progress line is the one taken back.
      expect(r.machine.dropped).toEqual([1]);
    });

    test('a synthesis failure AFTER the reading decided still gets the one-line reply read', async () => {
      const r = rig({ sink: 'real' });
      mounted = await mount(r.tree(START));
      const ask = person('u1');
      const text = '<voice>The release is blocked by one failing check.</voice>';
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'working', at: 1_000 }));
      // The turn ends while the machine is still making the line: the reading finds it being said and waits.
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'your-turn', at: 10_000 }));
      await settle();
      expect(r.synth.spoken).toHaveLength(0);
      await interact(() => r.machine.heard(0, 'failed', 'reply_voice_absent'));
      await settle();
      expect(r.synth.spoken.map(each => each.text).join(' ')).toContain('release is blocked');
    });

    test('a late failure after the person has sent something new says nothing', async () => {
      const r = rig({ sink: 'real' });
      mounted = await mount(r.tree(START));
      const ask = person('u1');
      const text = '<voice>Build is green.</voice>';
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'working', at: 1_000 }));
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'your-turn', at: 10_000 }));
      await settle();
      // The conversation moved on to a new turn: the failed line of the old one is no longer anyone's to say.
      await mounted.render(
        r.tree({ rows: [person('u0'), ask, ferret(text), person('u2')], turn: 'working', at: 20_000 }),
      );
      r.machine.heard(0, 'failed', 'reply_voice_absent');
      await settle();
      expect(r.synth.spoken).toHaveLength(0);
    });

    test('only the lines that did not play are read: the played one is not said twice', async () => {
      const r = rig({ sink: 'real' });
      mounted = await mount(r.tree(START));
      const ask = person('u1');
      const text = '<voice>On it.</voice>\n\n<voice>Build is green.</voice>';
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'working', at: 1_000 }));
      r.machine.heard(0, 'started');
      r.machine.heard(0, 'finished');
      r.machine.heard(1, 'failed', 'reply_voice_absent');
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'your-turn', at: 10_000 }));
      await settle();
      const heard = r.synth.spoken.map(each => each.text).join(' ');
      expect(heard).toContain('Build is green');
      expect(heard).not.toContain('On it');
    });

    test('a line still being said when the turn ends is not said again', async () => {
      const r = rig({ sink: 'real' });
      mounted = await mount(r.tree(START));
      const ask = person('u1');
      const text = '<voice>Build is green.</voice>';
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'working', at: 1_000 }));
      r.machine.heard(0, 'started');
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'your-turn', at: 10_000 }));
      await settle();
      expect(r.synth.spoken).toHaveLength(0);
    });
  });

  test('a voice that takes no line leaves the whole reply to the reading at the end, as before', async () => {
    const r = rig({ sink: 'refuses' });
    mounted = await mount(r.tree(START));
    const ask = person('u1');
    const text = '<voice>On it.</voice>\n\n<voice>All green.</voice>';
    await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'working', at: 1_000 }));
    await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(text)], turn: 'your-turn', at: 10_000 }));
    await settle();
    expect(r.said).toEqual([]);
    expect(r.synth.spoken.length).toBeGreaterThan(0);
  });

  test('voice mode off: nothing is handed over, and nothing is remembered for the next time', async () => {
    const r = rig();
    const ask = person('u1');
    const rows = [person('u0'), ask, ferret('<voice>On it.</voice>')];
    mounted = await mount(r.tree({ ...START, active: false }));
    await mounted.render(r.tree({ rows, turn: 'working', at: 1_000, active: false }));
    expect(r.said).toEqual([]);
    // Switched on with that line already in the conversation: it is history now, and is not said.
    await mounted.render(r.tree({ rows, turn: 'working', at: 1_000, active: true }));
    expect(r.said).toEqual([]);
    await mounted.render(
      r.tree({
        rows: [person('u0'), ask, ferret('<voice>On it.</voice>\n\n<voice>Next.</voice>')],
        turn: 'working',
        at: 1_000,
      }),
    );
    expect(r.said.map(({ id: _id, ...line }) => line)).toEqual([{ text: 'Next.', kind: 'first' }]);
  });
});

describe('Speak progress off (the default in the app): the opener and the answer are said, nothing between', () => {
  const ask = person('u1');
  const OPENER = '<voice>I will check the sign-in code and the tests, give me a minute.</voice>';
  const OPENER_TEXT = 'I will check the sign-in code and the tests, give me a minute.';
  const turnOf = (text: string, turn: Page['turn'], extra: readonly PickerRow[] = []): Page => ({
    rows: [person('u0'), ask, ferret(text), ...extra],
    turn,
    at: turn === 'working' ? 1_000 : 10_000,
  });
  /** [opener, tool use, answer], as the page sees it once the answer has closed. */
  const withAnswer = (turn: Page['turn']): Page => ({
    rows: [person('u0'), ask, ferret(OPENER), tool(), ferret('<voice>The tests pass.</voice>', 'a2')],
    turn,
    at: turn === 'working' ? 1_000 : 10_000,
  });

  test('a turn of [opener, tool use, answer] says the opener before the tool runs AND the answer when the turn ends', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    await mounted.render(r.tree(turnOf(OPENER, 'working')));
    // Said at once, before any tool: this is what makes a long search not feel long.
    expect(r.said.map(({ id: _id, ...line }) => line)).toEqual([{ text: OPENER_TEXT, kind: 'first' }]);
    await mounted.render(r.tree(turnOf(OPENER, 'working', [tool()])));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT]);
    await mounted.render(r.tree(withAnswer('working')));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT]);
    await mounted.render(r.tree(withAnswer('your-turn')));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT, 'The tests pass.']);
    await settle();
    // The end-of-turn reading has nothing left to say: both lines were said live.
    expect(r.synth.spoken).toHaveLength(0);
  });

  test('a turn that is only a clarifying question says it, once', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    await mounted.render(r.tree(turnOf('<voice>Which repo do you mean?</voice>', 'working')));
    expect(r.said.map(line => line.text)).toEqual(['Which repo do you mean?']);
    await mounted.render(r.tree(turnOf('<voice>Which repo do you mean?</voice>', 'your-turn')));
    await settle();
    expect(r.said.map(line => line.text)).toEqual(['Which repo do you mean?']);
    expect(r.synth.spoken).toHaveLength(0);
  });

  test('a progress line between the opener and the answer is held, and a tool after it never drops it: it is said, in order, when the turn ends (review 4015, round 1)', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const opener = ferret(OPENER);
    const step = ferret('<voice>Reading the logs.</voice>', 'a2');
    await mounted.render(r.tree({ rows: [person('u0'), ask, opener], turn: 'working', at: 1_000 }));
    await mounted.render(r.tree({ rows: [person('u0'), ask, opener, step], turn: 'working', at: 1_000 }));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT]);
    const answer = ferret('<voice>Found the cause.</voice>', 'a3');
    await mounted.render(
      r.tree({ rows: [person('u0'), ask, opener, step, tool(), answer], turn: 'working', at: 1_000 }),
    );
    await mounted.render(
      r.tree({ rows: [person('u0'), ask, opener, step, tool(), answer], turn: 'your-turn', at: 10_000 }),
    );
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT, 'Reading the logs.', 'Found the cause.']);
  });

  test('narration and the tool call after it arriving in ONE update are held, not dropped: said in order with the answer when the turn ends (review 4015, round 1)', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const opener = ferret(OPENER);
    await mounted.render(r.tree({ rows: [person('u0'), ask, opener], turn: 'working', at: 1_000 }));
    const step = ferret('<voice>Reading the logs.</voice>', 'a2');
    const answer = ferret('<voice>Found the cause.</voice>', 'a3');
    // The narration, the tool after it and the answer all arrive together.
    const rows = [person('u0'), ask, opener, step, tool(), answer];
    await mounted.render(r.tree({ rows, turn: 'working', at: 1_000 }));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT]);
    await mounted.render(r.tree({ rows, turn: 'your-turn', at: 10_000 }));
    await settle();
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT, 'Reading the logs.', 'Found the cause.']);
    // Nothing was left for the end-of-turn reading.
    expect(r.synth.spoken).toHaveLength(0);
  });

  describe('the transcript drawn ahead of the turn state, with the real queue', () => {
    const SPOKEN = (r: ReturnType<typeof rig>) => r.machine.spoken.map(line => line.text);
    const step = ferret('<voice>Reading the logs.</voice>', 'a2');
    const answer = ferret('<voice>Found the cause.</voice>', 'a3');

    for (const before of ['working', 'your-turn'] as const) {
      test(`narration arriving with its tool call at your-turn (the view before was ${before}) is held, never dropped: opener, then the narration and the answer at the end`, async () => {
        const r = rig({ sink: 'real', speakProgress: false });
        mounted = await mount(r.tree(START));
        const opener = ferret(OPENER);
        await mounted.render(r.tree({ rows: [person('u0'), ask, opener], turn: before, at: 1_000 }));
        expect(SPOKEN(r)).toEqual([OPENER_TEXT]);
        // The transcript got ahead of the turn state: narration and the tool after it, drawn while the state is not `working`.
        const rows = [person('u0'), ask, opener, tool(), step, tool('t2')];
        await mounted.render(r.tree({ rows, turn: 'your-turn', at: 10_000 }));
        await settle();
        expect(SPOKEN(r)).toEqual([OPENER_TEXT, 'Reading the logs.']);
        await mounted.render(r.tree({ rows: [...rows, answer], turn: 'your-turn', at: 10_000 }));
        await settle();
        expect(SPOKEN(r)).toEqual([OPENER_TEXT, 'Reading the logs.', 'Found the cause.']);
      });
    }
  });

  describe('the transcript drawn ahead of the turn state, narration not yet followed by its tool', () => {
    const SPOKEN = (r: ReturnType<typeof rig>) => r.machine.spoken.map(line => line.text);
    const step = ferret('<voice>Reading the logs.</voice>', 'a2');
    const answer = ferret('<voice>Found the cause.</voice>', 'a3');

    test("the previous turn's your-turn (dated before this message) never lets the narration start: it is held, then said with the answer at the end", async () => {
      const r = rig({ sink: 'real', speakProgress: false });
      mounted = await mount(r.tree(START));
      // The previous turn ended at -1_000; the person's message of this turn is at AT, and chat has not moved the state yet.
      const stale = { turn: 'your-turn', at: -1_000 } as const;
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(OPENER)], ...stale }));
      expect(SPOKEN(r)).toEqual([OPENER_TEXT]);
      // [person, opener, tool, narration]: the narration has no tool after it yet, and the state is still the old one.
      const rows = [person('u0'), ask, ferret(OPENER), tool(), step];
      await mounted.render(r.tree({ rows, ...stale }));
      await settle();
      expect(SPOKEN(r)).toEqual([OPENER_TEXT]);
      // The state lands, then the next tool and the answer, then the turn ends.
      await mounted.render(r.tree({ rows, turn: 'working', at: 1_000 }));
      const more = [...rows, tool('t2'), answer];
      await mounted.render(r.tree({ rows: more, turn: 'working', at: 1_000 }));
      await settle();
      expect(SPOKEN(r)).toEqual([OPENER_TEXT]);
      await mounted.render(r.tree({ rows: more, turn: 'your-turn', at: 10_000 }));
      await settle();
      expect(SPOKEN(r)).toEqual([OPENER_TEXT, 'Reading the logs.', 'Found the cause.']);
    });

    test('a fast turn that ends between polls (chat never showed working) still says its answer once the state is dated after the message', async () => {
      const r = rig({ sink: 'real', speakProgress: false });
      mounted = await mount(r.tree(START));
      const stale = { turn: 'your-turn', at: -1_000 } as const;
      const rows = [person('u0'), ask, ferret(OPENER), tool(), answer];
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(OPENER)], ...stale }));
      await mounted.render(r.tree({ rows, ...stale }));
      await settle();
      expect(SPOKEN(r)).toEqual([OPENER_TEXT]);
      await mounted.render(r.tree({ rows, turn: 'your-turn', at: 10_000 }));
      await settle();
      expect(SPOKEN(r)).toEqual([OPENER_TEXT, 'Found the cause.']);
    });
  });

  // The daemon can miss a whole short turn between two looks: it never records `working`, so the state stays the previous
  // turn's `your-turn`, dated before the message, for good. Holding may only defer a line: the answer is said once the rows go still.
  describe('a turn the daemon never saw working (the state stays the previous turn’s), with the real queue', () => {
    const SPOKEN = (r: ReturnType<typeof rig>) => r.machine.spoken.map(line => line.text);
    const stale = { turn: 'your-turn', at: -1_000 } as const;
    const SETTLE_MS = 300;
    const answer = ferret('<voice>Found the cause.</voice>', 'a3');

    test('[opener, tool, answer]: the answer is said once the rows go still', async () => {
      const r = rig({ sink: 'real', speakProgress: false, settleMs: SETTLE_MS });
      mounted = await mount(r.tree(START));
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(OPENER)], ...stale }));
      expect(SPOKEN(r)).toEqual([OPENER_TEXT]);
      await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(OPENER), tool(), answer], ...stale }));
      expect(SPOKEN(r)).toEqual([OPENER_TEXT]);
      await settle(SETTLE_MS * 2);
      expect(SPOKEN(r)).toEqual([OPENER_TEXT, 'Found the cause.']);
      // The reading at the end of the turn never says it again.
      expect(r.synth.spoken).toHaveLength(0);
    });

    test('a turn that starts with a tool: its only line, the answer, is said once the rows go still', async () => {
      const r = rig({ sink: 'real', speakProgress: false, settleMs: SETTLE_MS });
      mounted = await mount(r.tree(START));
      await mounted.render(r.tree({ rows: [person('u0'), ask, tool(), answer], ...stale }));
      expect(SPOKEN(r)).toEqual([]);
      await settle(SETTLE_MS * 2);
      expect(SPOKEN(r)).toEqual(['Found the cause.']);
    });

    test('one message, no tool (opener + answer in one reply): both are said', async () => {
      const r = rig({ sink: 'real', speakProgress: false, settleMs: SETTLE_MS });
      mounted = await mount(r.tree(START));
      const reply = ferret(`${OPENER}\n\n<voice>It is on line forty.</voice>`);
      await mounted.render(r.tree({ rows: [person('u0'), ask, reply], ...stale }));
      expect(SPOKEN(r)).toEqual([OPENER_TEXT]);
      await settle(SETTLE_MS * 2);
      expect(SPOKEN(r)).toEqual([OPENER_TEXT, 'It is on line forty.']);
    });

    test('narration followed by its tool within the wait is still held, never dropped; it is said with the answer after it', async () => {
      const r = rig({ sink: 'real', speakProgress: false, settleMs: SETTLE_MS });
      mounted = await mount(r.tree(START));
      const step = ferret('<voice>Reading the logs.</voice>', 'a2');
      const rows = [person('u0'), ask, ferret(OPENER), tool(), step];
      await mounted.render(r.tree({ rows, ...stale }));
      await settle(SETTLE_MS / 3);
      await mounted.render(r.tree({ rows: [...rows, tool('t2'), answer], ...stale }));
      await settle(SETTLE_MS * 2);
      expect(SPOKEN(r)).toEqual([OPENER_TEXT, 'Reading the logs.', 'Found the cause.']);
    });

    test('the chat republishing EQUAL rows (a fresh array every poll) does not restart the wait: the answer is said after it', async () => {
      const r = rig({ sink: 'real', speakProgress: false, settleMs: SETTLE_MS });
      mounted = await mount(r.tree(START));
      const rows = [person('u0'), ask, tool(), answer];
      await mounted.render(r.tree({ rows, ...stale }));
      // The production cadence, scaled: a poll well inside the wait, each returning the same rows in a new array.
      for (let poll = 0; poll < 6; poll += 1) {
        await settle(SETTLE_MS / 3);
        await mounted.render(r.tree({ rows: [...rows], ...stale }));
      }
      expect(SPOKEN(r)).toEqual(['Found the cause.']);
    });

    test('a real new row during equal-rows polling still restarts the wait; the narration before its tool is held, not dropped', async () => {
      const r = rig({ sink: 'real', speakProgress: false, settleMs: SETTLE_MS });
      mounted = await mount(r.tree(START));
      const step = ferret('<voice>Reading the logs.</voice>', 'a2');
      const rows = [person('u0'), ask, ferret(OPENER), tool(), step];
      await mounted.render(r.tree({ rows, ...stale }));
      await settle(SETTLE_MS / 3);
      await mounted.render(r.tree({ rows: [...rows], ...stale }));
      await settle(SETTLE_MS / 3);
      await mounted.render(r.tree({ rows: [...rows, tool('t2'), answer], ...stale }));
      expect(SPOKEN(r)).toEqual([OPENER_TEXT]);
      await settle(SETTLE_MS * 2);
      expect(SPOKEN(r)).toEqual([OPENER_TEXT, 'Reading the logs.', 'Found the cause.']);
    });

    test('a state that is working holds the lines past the wait: only the dated end releases them', async () => {
      const r = rig({ sink: 'real', speakProgress: false, settleMs: SETTLE_MS });
      mounted = await mount(r.tree(START));
      const rows = [person('u0'), ask, ferret(OPENER), tool(), answer];
      await mounted.render(r.tree({ rows, turn: 'working', at: 1_000 }));
      await settle(SETTLE_MS * 2);
      expect(SPOKEN(r)).toEqual([OPENER_TEXT]);
      await mounted.render(r.tree({ rows, turn: 'your-turn', at: 10_000 }));
      expect(SPOKEN(r)).toEqual([OPENER_TEXT, 'Found the cause.']);
    });
  });

  test('a ferret that starts with a tool skipped the opener: its first tagged line is progress, held, not said at once', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const status = ferret('<voice>Still reading the logs.</voice>', 'a2');
    await mounted.render(r.tree({ rows: [person('u0'), ask, tool(), status], turn: 'working', at: 1_000 }));
    expect(r.said).toEqual([]);
    // A tool after it drops nothing; the answer that follows is said with it when the turn ends.
    const answer = ferret('<voice>Found the cause.</voice>', 'a3');
    const rows = [person('u0'), ask, tool(), status, tool('t2'), answer];
    await mounted.render(r.tree({ rows, turn: 'working', at: 1_000 }));
    expect(r.said).toEqual([]);
    await mounted.render(r.tree({ rows, turn: 'your-turn', at: 10_000 }));
    expect(r.said.map(line => line.text)).toEqual(['Still reading the logs.', 'Found the cause.']);
  });

  test('Speak progress ON still says that first line after a tool as it closes', async () => {
    const r = rig({ speakProgress: true });
    mounted = await mount(r.tree(START));
    const status = ferret('<voice>Still reading the logs.</voice>', 'a2');
    await mounted.render(r.tree({ rows: [person('u0'), ask, tool(), status], turn: 'working', at: 1_000 }));
    expect(r.said.map(({ id: _id, ...line }) => line)).toEqual([{ text: 'Still reading the logs.', kind: 'line' }]);
  });

  test('the answer is held while the ferret works and said once when the turn ends', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const text = `${OPENER}\n\n<voice>Found the bug.</voice>`;
    await mounted.render(r.tree(turnOf(text, 'working')));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT]);
    await mounted.render(r.tree(turnOf(text, 'your-turn')));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT, 'Found the bug.']);
  });

  test('a held line is never started from a hidden tab when the turn ends', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const text = `${OPENER}\n\n<voice>Found the bug.</voice>`;
    await mounted.render(r.tree(turnOf(text, 'working')));
    await mounted.render(r.tree({ ...turnOf(text, 'working'), visible: false }));
    await mounted.render(r.tree({ ...turnOf(text, 'your-turn'), visible: false }));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT]);
  });

  test('the person cutting in drops what was held', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const text = `${OPENER}\n\n<voice>Found the bug.</voice>`;
    await mounted.render(r.tree(turnOf(text, 'working')));
    await interact(async () => r.cut());
    await mounted.render(r.tree(turnOf(text, 'your-turn')));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT]);
  });

  test('turned ON, a line is said as it closes, as before', async () => {
    const r = rig({ speakProgress: true });
    mounted = await mount(r.tree(START));
    await mounted.render(r.tree(turnOf('<voice>Looking.</voice>', 'working')));
    expect(r.said.map(line => line.text)).toEqual(['Looking.']);
  });
});

describe('every block is said once, as soon as it is final (review 4015, round 1)', () => {
  const ask = person('u1');

  test('an unclosed block of a finished transcript row (never a draft) is said as it lands, not left to the reading after the turn ends', async () => {
    const r = rig({ speakProgress: true });
    mounted = await mount(r.tree(START));
    const rows = [person('u0'), ask, ferret('<voice>The answer, never closed.')];
    await mounted.render(r.tree({ rows, turn: 'working', at: 1_000 }));
    expect(r.said.map(line => line.text)).toEqual(['The answer, never closed.']);
    await mounted.render(r.tree({ rows, turn: 'your-turn', at: 10_000 }));
    expect(r.said.map(line => line.text)).toEqual(['The answer, never closed.']);
    await settle();
    // Said live, so the reading at the end of the turn has nothing left: once.
    expect(r.synth.spoken).toHaveLength(0);
  });

  test('voice mode turned on during a transcript reconnect: the block that closes after the switch-on is said when the daemon answers', async () => {
    const r = rig({ speakProgress: true });
    const old = [person('u0'), ferret('<voice>Old news.</voice>', 'a0')];
    mounted = await mount(r.tree({ rows: old, turn: 'your-turn', at: -1_000, live: false }));
    const rows = [...old, ask, ferret('<voice>Brand new.</voice>')];
    await mounted.render(r.tree({ rows, turn: 'working', at: 1_000, live: false }));
    expect(r.said).toEqual([]);
    await mounted.render(r.tree({ rows, turn: 'working', at: 1_000, live: true }));
    expect(r.said.map(line => line.text)).toEqual(['Brand new.']);
  });

  test("the turn before's last block, closing in the same update as his next message, is said at once even while progress is held", async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const half = ferret('<voice>Opener here.</voice>');
    await mounted.render(r.tree({ rows: [person('u0'), ask, half], turn: 'working', at: 1_000 }));
    expect(r.said.map(line => line.text)).toEqual(['Opener here.']);
    const closed = ferret('<voice>Opener here.</voice>\n\n<voice>Final bit.</voice>');
    await mounted.render(r.tree({ rows: [person('u0'), ask, closed, person('u2')], turn: 'working', at: 1_000 }));
    expect(r.said.map(line => line.text)).toEqual(['Opener here.', 'Final bit.']);
  });
});

describe('Speak progress off never takes a closed block out of the real machine queue (review 4015, round 2)', () => {
  const ask = person('u1');

  test('a tool call and the answer arriving in the end-of-turn update leave the held narration queued and said, in order', async () => {
    const r = rig({ sink: 'real', speakProgress: false });
    mounted = await mount(r.tree(START));
    const opener = ferret('<voice>Checking the build now.</voice>');
    const step = ferret('<voice>Reading the logs.</voice>', 'a2');
    await mounted.render(r.tree({ rows: [person('u0'), ask, opener, tool(), step], turn: 'working', at: 1_000 }));
    expect(r.machine.spoken.map(line => line.text)).toEqual(['Checking the build now.']);
    // The narration was held; the tool after it and the answer arrive in the very update that ends the turn.
    const answer = ferret('<voice>Found the cause.</voice>', 'a3');
    await mounted.render(
      r.tree({ rows: [person('u0'), ask, opener, tool(), step, tool('t2'), answer], turn: 'your-turn', at: 10_000 }),
    );
    await settle();
    expect(r.machine.dropped).toEqual([]);
    expect(r.machine.spoken.map(line => line.text)).toEqual([
      'Checking the build now.',
      'Reading the logs.',
      'Found the cause.',
    ]);
  });

  test('a finished transcript row (not a draft) counts as landed: its unclosed block is said then, while the state still says working', async () => {
    const r = rig({ speakProgress: true });
    mounted = await mount(r.tree(START));
    const rows = [person('u0'), ask, ferret('<voice>Opener here.</voice>\n\n<voice>The answer, never closed.')];
    await mounted.render(r.tree({ rows, turn: 'working', at: 1_000 }));
    expect(r.said.map(line => line.text)).toEqual(['Opener here.', 'The answer, never closed.']);
  });
});

describe('barge-in memory and the cache (review 4015, round 2)', () => {
  const ask = person('u1');

  test('the person cutting in: the block that closes in the update carrying his next message is never said', async () => {
    const r = rig({ speakProgress: true });
    mounted = await mount(r.tree(START));
    await mounted.render(
      r.tree({ rows: [person('u0'), ask, ferret('<voice>Part one.</voice>')], turn: 'working', at: 1_000 }),
    );
    expect(r.said.map(line => line.text)).toEqual(['Part one.']);
    await interact(() => r.cut());
    const closed = ferret('<voice>Part one.</voice>\n\n<voice>The block he cut off.</voice>');
    await mounted.render(r.tree({ rows: [person('u0'), ask, closed, person('u2')], turn: 'working', at: 1_000 }));
    expect(r.said.map(line => line.text)).toEqual(['Part one.']);
    // His next turn is clean: its own block is said.
    await mounted.render(
      r.tree({
        rows: [person('u0'), ask, closed, person('u2'), ferret('<voice>A new answer.</voice>', 'a2')],
        turn: 'working',
        at: 1_000,
      }),
    );
    expect(r.said.map(line => line.text)).toEqual(['Part one.', 'A new answer.']);
  });

  test('an unclosed finished reply in the cached copy is not said when the identical authoritative copy arrives', async () => {
    const r = rig({ speakProgress: true });
    const rows = [person('u0'), ask, ferret('<voice>Done, but never closed.')];
    mounted = await mount(r.tree({ rows, turn: 'your-turn', at: 10_000, live: false }));
    await mounted.render(r.tree({ rows, turn: 'your-turn', at: 10_000, live: true }));
    await settle();
    expect(r.said).toEqual([]);
  });
});
