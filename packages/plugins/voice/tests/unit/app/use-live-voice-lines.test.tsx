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
  const hushes: number[] = [];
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
      hush: () => void hushes.push(1),
    }),
    replyState: () => 'ready',
    player: { remainingMs: () => 0 },
    every: () => () => undefined,
  });
  return {
    sink: live as LiveSink,
    spoken,
    dropped,
    /** Each time the machine was told to hush (a plain stop: the ferret is told nothing). */
    hushes,
    /** A line's sound as the stream reports it. */
    heard: (id: number, event: SpeechLineEvent['event'], code?: string) =>
      live.onSpeech(code === undefined ? { id, event } : { id, event, code }),
  };
}

function rig(
  options: { sink?: 'takes' | 'refuses' | 'none' | 'real'; speakProgress?: boolean } = {},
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

  test('a new message from the person stops everything older at once (a plain hush, nothing taken back one by one), then the new turn’s lines follow', async () => {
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
    // The owner's call 2026-12-24 (replaces 2026-12-20): what the turn before still had to say is stopped by a plain hush, and the
    // ferret is told nothing (no cut).
    expect(r.machine.spoken.map(line => line.text)).toEqual(['On it.', 'Checking the build.', 'Next one.']);
    expect(r.machine.hushes).toHaveLength(1);
    expect(r.machine.dropped).toEqual([]);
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

  test('the person’s next message stops the turn before for good: what it said stays said, nothing of it comes back', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const ask = person('u1');
    const answer = ferret('<voice>On it.</voice>\n\n<voice>All green.</voice>');
    await mounted.render(r.tree({ rows: [person('u0'), ask, answer], turn: 'working', at: 1_000 }));
    // Nothing is held: both blocks are said as they close.
    expect(r.said.map(line => line.text)).toEqual(['On it.', 'All green.']);
    const quiets = r.quieted.length;
    await mounted.render(r.tree({ rows: [person('u0'), ask, answer, person('u2')], turn: 'working', at: 2_000 }));
    expect(r.quieted.length).toBe(quiets + 1);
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

  test('a newer message stops the end-of-turn reading of the older one (a plain stop, no cut) at once', async () => {
    const r = rig({ sink: 'refuses' });
    mounted = await mount(r.tree(START));
    const ask = person('u1');
    const first = ferret('<voice>First answer.</voice>');
    await mounted.render(r.tree({ rows: [person('u0'), ask, first], turn: 'working', at: 1_000 }));
    await mounted.render(r.tree({ rows: [person('u0'), ask, first], turn: 'your-turn', at: 10_000 }));
    await settle();
    expect(r.synth.spoken.map(each => each.text).join(' ')).toContain('First answer');
    expect(r.controller.getState().status).toBe('reading');
    const second = ferret('<voice>Second answer.</voice>', 'a2');
    await mounted.render(r.tree({ rows: [person('u0'), ask, first, second], turn: 'working', at: 12_000 }));
    expect(r.controller.getState().status).toBe('stopped');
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
    // The person's message that began this turn stopped everything older once (a plain hush); counted from here.
    const base = r.quieted.length;
    expect(base).toBe(1);
    await mounted.render(r.tree(page(false)));
    expect(r.quieted).toHaveLength(base + 1);
    await mounted.render(r.tree(page(true)));
    expect(r.quieted).toHaveLength(base + 1);
    // Voice mode off while hidden: nothing of voice mode is there to quiet.
    await mounted.render(r.tree(page(false, false)));
    expect(r.quieted).toHaveLength(base + 1);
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

    test('narration the ferret worked past is hushed with the older message when the newer one speaks, never taken back line by line', async () => {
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
      // Each newer message hushed what the older one still had: the reading logs line and the opener before it.
      expect(r.machine.hushes).toHaveLength(2);
      expect(r.machine.dropped).toEqual([]);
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

    test('a result that opens with the sentence a progress line said is a message of its own: it speaks, the older ones were hushed', async () => {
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
      // The progress line and the opener before it were hushed by the newer messages, not taken back one by one.
      expect(r.machine.hushes).toHaveLength(2);
      expect(r.machine.dropped).toEqual([]);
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

describe('Speak progress off (the default in the app): a line is said as it closes, only narration a tool already followed is left out', () => {
  const ask = person('u1');
  const OPENER = '<voice>I will check the sign-in code and the tests, give me a minute.</voice>';
  const OPENER_TEXT = 'I will check the sign-in code and the tests, give me a minute.';
  const turnOf = (text: string, turn: Page['turn'], extra: readonly PickerRow[] = []): Page => ({
    rows: [person('u0'), ask, ferret(text), ...extra],
    turn,
    at: turn === 'working' ? 1_000 : 10_000,
  });

  test('a turn of [opener, tool use, answer]: the opener is said before the tool runs AND the answer as it closes, not when the turn ends', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    await mounted.render(r.tree(turnOf(OPENER, 'working')));
    // Said at once, before any tool: this is what makes a long search not feel long.
    expect(r.said.map(({ id: _id, ...line }) => line)).toEqual([{ text: OPENER_TEXT, kind: 'first' }]);
    await mounted.render(r.tree(turnOf(OPENER, 'working', [tool()])));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT]);
    // The answer is said the moment it closes, while the state still says working (the hold is over).
    const answered: Page = {
      rows: [person('u0'), ask, ferret(OPENER), tool(), ferret('<voice>The tests pass.</voice>', 'a2')],
      turn: 'working',
      at: 1_000,
    };
    await mounted.render(r.tree(answered));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT, 'The tests pass.']);
    await mounted.render(r.tree({ ...answered, turn: 'your-turn', at: 10_000 }));
    await settle();
    // The end-of-turn reading has nothing left to say: both lines were said live.
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT, 'The tests pass.']);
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

  test('both blocks of one message are said as they close, with no wait for the end of the turn', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const text = `${OPENER}\n\n<voice>Found the bug.</voice>`;
    await mounted.render(r.tree(turnOf(text, 'working')));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT, 'Found the bug.']);
    await mounted.render(r.tree(turnOf(text, 'your-turn')));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT, 'Found the bug.']);
  });

  test('narration whose tool call is already there when it lands is left out, and never read at the end; the opener is not', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const opener = ferret(OPENER);
    await mounted.render(r.tree({ rows: [person('u0'), ask, opener], turn: 'working', at: 1_000 }));
    const step = ferret('<voice>Reading the logs.</voice>', 'a2');
    // The narration and the tool after it arrive in ONE update: left out, and it does not stop the opener either.
    await mounted.render(r.tree({ rows: [person('u0'), ask, opener, step, tool()], turn: 'working', at: 1_000 }));
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT]);
    const quiets = r.quieted.length;
    const answer = ferret('<voice>Found the cause.</voice>', 'a3');
    const rows = [person('u0'), ask, opener, step, tool(), answer];
    await mounted.render(r.tree({ rows, turn: 'your-turn', at: 10_000 }));
    await settle();
    expect(r.said.map(line => line.text)).toEqual([OPENER_TEXT, 'Found the cause.']);
    // The answer is a newer message: it stopped the older one first.
    expect(r.quieted.length).toBe(quiets + 1);
    expect(r.synth.spoken).toHaveLength(0);
  });

  test('an opener whose tool call lands with it is still said', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    await mounted.render(r.tree(turnOf(OPENER, 'working', [tool()])));
    expect(r.said.map(({ id: _id, ...line }) => line)).toEqual([{ text: OPENER_TEXT, kind: 'first' }]);
  });

  test('a ferret that starts with a tool has no opener: its first tagged line is said as it closes, as a plain line', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const status = ferret('<voice>Still reading the logs.</voice>', 'a2');
    await mounted.render(r.tree({ rows: [person('u0'), ask, tool(), status], turn: 'working', at: 1_000 }));
    expect(r.said.map(({ id: _id, ...line }) => line)).toEqual([{ text: 'Still reading the logs.', kind: 'line' }]);
    // A tool after it comes too late: it was said already, and the answer that follows is said as it closes.
    const answer = ferret('<voice>Found the cause.</voice>', 'a3');
    await mounted.render(
      r.tree({ rows: [person('u0'), ask, tool(), status, tool('t2'), answer], turn: 'working', at: 1_000 }),
    );
    expect(r.said.map(line => line.text)).toEqual(['Still reading the logs.', 'Found the cause.']);
  });

  test('Speak progress ON says narration the tool call already followed', async () => {
    const r = rig({ speakProgress: true });
    mounted = await mount(r.tree(START));
    const status = ferret('<voice>Still reading the logs.</voice>', 'a2');
    await mounted.render(r.tree({ rows: [person('u0'), ask, ferret(OPENER), status, tool()], turn: 'working', at: 1_000 }));
    expect(r.said.map(line => line.text)).toEqual(['Still reading the logs.']);
  });

  test('a line that closes in a hidden tab is never said, not then and not on return', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const text = `${OPENER}\n\n<voice>Found the bug.</voice>`;
    await mounted.render(r.tree({ ...turnOf(text, 'working'), visible: false }));
    await mounted.render(r.tree({ ...turnOf(text, 'your-turn'), visible: false }));
    await settle();
    expect(r.said).toEqual([]);
    expect(r.synth.spoken).toHaveLength(0);
  });

  test('the person cutting in: what the ferret writes after it is never said', async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    await mounted.render(r.tree(turnOf(OPENER, 'working')));
    await interact(async () => r.cut());
    const text = `${OPENER}\n\n<voice>Found the bug.</voice>`;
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

  test("the turn before's last block, closing in the same update as his next message, is never said: his message stopped that turn", async () => {
    const r = rig({ speakProgress: false });
    mounted = await mount(r.tree(START));
    const half = ferret('<voice>Opener here.</voice>');
    await mounted.render(r.tree({ rows: [person('u0'), ask, half], turn: 'working', at: 1_000 }));
    expect(r.said.map(line => line.text)).toEqual(['Opener here.']);
    const closed = ferret('<voice>Opener here.</voice>\n\n<voice>Final bit.</voice>');
    await mounted.render(r.tree({ rows: [person('u0'), ask, closed, person('u2')], turn: 'working', at: 1_000 }));
    expect(r.said.map(line => line.text)).toEqual(['Opener here.']);
  });
});

describe('Speak progress off with the real machine queue (review 4015, round 2; hold removed 2026-12-24)', () => {
  const ask = person('u1');

  test('narration is said as it closes; the answer arriving with the end of the turn hushes it and is said in its place', async () => {
    const r = rig({ sink: 'real', speakProgress: false });
    mounted = await mount(r.tree(START));
    const opener = ferret('<voice>Checking the build now.</voice>');
    const step = ferret('<voice>Reading the logs.</voice>', 'a2');
    await mounted.render(r.tree({ rows: [person('u0'), ask, opener], turn: 'working', at: 1_000 }));
    await mounted.render(r.tree({ rows: [person('u0'), ask, opener, tool(), step], turn: 'working', at: 1_000 }));
    expect(r.machine.spoken.map(line => line.text)).toEqual(['Checking the build now.', 'Reading the logs.']);
    // The tool after it and the answer arrive in the very update that ends the turn: the answer is a newer message.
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
