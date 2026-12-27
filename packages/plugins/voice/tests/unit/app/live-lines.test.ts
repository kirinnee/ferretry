import { describe, expect, test } from 'bun:test';
import { createLiveLines } from '../../../app/lib/voice-mode/live-lines.ts';
import { staleProgress, type WaitingLine } from '../../../contract/index.ts';
import type { ReplyPlayer, SpeechLineEvent } from '../../../app/lib/stream/voice-stream.ts';

/**
 * V4, the queue policy: a line KNOWN to be progress that a newer line outdates while it still waits is dropped; the first line of a
 * turn, any line not known to be progress (the result among them) and a line already being heard never are. And the machine's voice end to end over a fake stream: a line is spoken
 * the moment it is handed over (it never waits for the turn), behind whatever is playing.
 */

describe('the queue policy: which waiting lines a newer one outdates', () => {
  const waiting = (...lines: [WaitingLine['kind'], boolean, boolean?][]): WaitingLine[] =>
    lines.map(([kind, progress, started]) => ({ kind, progress, started: started === true }));

  test('only lines KNOWN to be progress, that nobody has started to hear, with a newer line behind them', () => {
    expect(
      staleProgress(
        waiting(['first', true], ['line', true], ['line', true, true], ['line', false], ['line', true], ['line', true]),
      ),
    ).toEqual([1, 4]);
  });

  test('a line nobody called progress is kept, however many arrive after it', () => {
    expect(staleProgress(waiting(['first', false], ['line', false], ['line', false], ['line', false]))).toEqual([]);
    expect(staleProgress([])).toEqual([]);
  });

  test('the newest line is never outdated, and the first line of a turn is never outdated', () => {
    expect(staleProgress(waiting(['first', true], ['line', true]))).toEqual([]);
  });
});

interface Fake {
  readonly spoken: { id: number; text: string }[];
  readonly dropped: number[];
  readonly hushes: () => number;
  /** Plain hushes (no cut: nobody talked over it). */
  readonly plainHushes: () => number;
  readonly lines: ReturnType<typeof createLiveLines>;
  readonly active: boolean[];
  /** What `onWaiting` was told, in order. */
  readonly waits: boolean[];
  /** Opens or closes the stream (a reopen after a lost link). */
  setStream(open: boolean): void;
  /** Runs the catching-up timer of the newest line, if it is still running. */
  timeUp(): void;
  /** Milliseconds of sound the player still holds. */
  remaining: number;
  tick(): void;
  /** Whether the drain check is still running. */
  polling(): boolean;
}

function fake(options: { reply?: 'ready' | 'absent' | 'loading' | undefined; streamOpen?: boolean } = {}): Fake {
  const spoken: Fake['spoken'] = [];
  const dropped: number[] = [];
  let hushed = 0;
  let plain = 0;
  let nextId = 0;
  let ticker: (() => void) | undefined;
  const active: boolean[] = [];
  const waits: boolean[] = [];
  let late: (() => void) | undefined;
  const state = { remaining: 0, open: options.streamOpen !== false };
  const player: Pick<ReplyPlayer, 'remainingMs'> = { remainingMs: () => state.remaining };
  const lines = createLiveLines({
    stream: () =>
      !state.open
        ? undefined
        : {
            speak: text =>
              text.split('|').map(piece => {
                const id = nextId;
                nextId += 1;
                spoken.push({ id, text: piece });
                return { id, text: piece };
              }),
            drop: ids => void dropped.push(...ids),
            interrupt: () => {
              hushed += 1;
            },
            hush: () => {
              plain += 1;
            },
          },
    replyState: () => (options.reply === undefined && 'reply' in options ? undefined : (options.reply ?? 'ready')),
    player,
    onActive: next => void active.push(next),
    onWaiting: next => void waits.push(next),
    after: fn => {
      late = fn;
      return () => {
        late = undefined;
      };
    },
    every: tick => {
      ticker = tick;
      return () => {
        ticker = undefined;
      };
    },
  });
  return {
    spoken,
    dropped,
    hushes: () => hushed,
    plainHushes: () => plain,
    lines,
    active,
    waits,
    setStream: open => {
      state.open = open;
    },
    timeUp: () => late?.(),
    get remaining() {
      return state.remaining;
    },
    set remaining(value: number) {
      state.remaining = value;
    },
    tick: () => ticker?.(),
    polling: () => ticker !== undefined,
  };
}

const heard = (id: number, event: SpeechLineEvent['event']): SpeechLineEvent => ({ id, event });
const noop = (): void => undefined;
/** Records what became of each line: `outcomes[text]`. */
const track = (): { outcomes: Record<string, string>; ended: (text: string) => (outcome: string) => void } => {
  const outcomes: Record<string, string> = {};
  return {
    outcomes,
    ended: text => outcome => {
      outcomes[text] = outcome;
    },
  };
};

describe('live lines: speaking while the ferret works', () => {
  test('a line is handed to the machine voice at once, with no wait for the turn', () => {
    const f = fake();
    expect(f.lines.say({ id: 'Looking now.', text: 'Looking now.', kind: 'first' }, noop)).toBe(true);
    expect(f.spoken).toEqual([{ id: 0, text: 'Looking now.' }]);
    expect(f.active).toEqual([true]);
  });

  test('a newer line takes back a waiting line KNOWN to be progress, never the first line or an unmarked one', () => {
    const f = fake();
    const t = track();
    f.lines.say({ id: 'First.', text: 'First.', kind: 'first' }, t.ended('First.'));
    f.lines.say({ id: 'Step one.', text: 'Step one.', kind: 'line' }, t.ended('Step one.')); // waits behind the first line
    f.lines.say({ id: 'Step two.', text: 'Step two.', kind: 'line' }, t.ended('Step two.'));
    // Nothing said that step one is progress: it is kept.
    expect(f.dropped).toEqual([]);
    f.lines.outdate(['First.', 'Step one.']);
    // The first line is never a candidate; step one is progress with a newer line behind it.
    expect(f.dropped).toEqual([1]);
    expect(t.outcomes).toEqual({ 'Step one.': 'dropped' });
    expect(f.spoken.map(each => each.text)).toEqual(['First.', 'Step one.', 'Step two.']);
  });

  test('the newest line is kept even when it is called progress: nothing is behind it', () => {
    const f = fake();
    f.lines.say({ id: 'First.', text: 'First.', kind: 'first' }, noop);
    f.lines.say({ id: 'Step one.', text: 'Step one.', kind: 'line' }, noop);
    f.lines.outdate(['Step one.']);
    expect(f.dropped).toEqual([]);
    f.lines.say({ id: 'Step two.', text: 'Step two.', kind: 'line' }, noop);
    // The arrival of a newer line is what takes the older progress line back.
    f.lines.outdate(['Step one.']);
    expect(f.dropped).toEqual([1]);
  });

  test('a progress line already being heard is not taken back', () => {
    const f = fake();
    f.lines.say({ id: 'First.', text: 'First.', kind: 'first' }, noop);
    f.lines.say({ id: 'Step one.', text: 'Step one.', kind: 'line' }, noop);
    f.lines.onSpeech(heard(1, 'started'));
    f.lines.say({ id: 'Step two.', text: 'Step two.', kind: 'line' }, noop);
    f.lines.outdate(['Step one.']);
    expect(f.dropped).toEqual([]);
  });

  test('a line is PLAYED only once the player has finished with its sound', () => {
    const f = fake();
    const t = track();
    f.lines.say({ id: 'Step one.', text: 'Step one.', kind: 'first' }, t.ended('Step one.'));
    f.lines.onSpeech(heard(0, 'started'));
    f.remaining = 800;
    f.lines.onSpeech(heard(0, 'finished'));
    expect(t.outcomes).toEqual({});
    f.tick();
    expect(t.outcomes).toEqual({});
    f.remaining = 0;
    f.tick();
    expect(t.outcomes).toEqual({ 'Step one.': 'played' });
  });

  test('a line the machine did not say, for any reason, ends failed: owed, so the end-of-turn reading says it (never silence)', () => {
    // A refusal (queue_full), a line the voice choked on (reply_voice_failed) and a voice that is gone all leave the line owed; the
    // reading says it in the session's one voice. Ending it dropped would mark it said, and the person would never hear it.
    for (const code of ['queue_full', 'reply_voice_failed', 'reply_voice_absent', 'reply_voice_slow']) {
      const f = fake();
      const t = track();
      f.lines.say({ id: 'Step one.', text: 'Step one.', kind: 'first' }, t.ended('Step one.'));
      f.lines.onSpeech({ id: 0, event: 'failed', code });
      expect(t.outcomes).toEqual({ 'Step one.': 'failed' });
    }
  });

  test('a machine voice that is absent takes nothing, so the end-of-turn reading keeps it', () => {
    expect(fake({ reply: 'absent' }).lines.say({ id: 'x', text: 'x', kind: 'first' }, noop)).toBe(false);
    // A voice still loading is not absent: the machine queues the line and speaks it as soon as it is ready.
    expect(fake({ reply: 'loading' }).lines.say({ id: 'x', text: 'x', kind: 'first' }, noop)).toBe(true);
  });

  test('it is active until its sound has been heard, then says so once', () => {
    const f = fake();
    f.lines.say({ id: 'Step one.', text: 'Step one.', kind: 'first' }, noop);
    f.lines.onSpeech(heard(0, 'started'));
    f.remaining = 800;
    f.lines.onSpeech(heard(0, 'finished'));
    f.tick();
    expect(f.active).toEqual([true]);
    f.remaining = 0;
    f.tick();
    expect(f.active).toEqual([true, false]);
  });

  test('barge-in hushes the stream once, drops what waited for good and goes quiet', () => {
    const f = fake();
    const t = track();
    f.lines.say({ id: 'First.', text: 'First.', kind: 'first' }, t.ended('First.'));
    f.lines.say({ id: 'Step one.', text: 'Step one.', kind: 'line' }, t.ended('Step one.'));
    f.lines.hush();
    expect(f.hushes()).toBe(1);
    expect(f.active).toEqual([true, false]);
    // Dropped, not unplayed: the end-of-turn reading never says them (round 9: it does not go on reading the interrupted turn).
    expect(t.outcomes).toEqual({ 'First.': 'dropped', 'Step one.': 'dropped' });
    // Nothing is left to be outdated by the next line.
    f.lines.say({ id: 'Step two.', text: 'Step two.', kind: 'line' }, noop);
    f.lines.outdate(['Step one.']);
    expect(f.dropped).toEqual([]);
    f.lines.hush();
    f.lines.hush();
    // Each stop by the person is told to the machine, the second with nothing left to stop as well.
    expect(f.hushes()).toBe(3);
  });

  test('a cut stops the sound still playing even when every line has been handed over (round 10)', () => {
    const f = fake();
    // The lines were all said to the player and their entries are gone, yet 600 ms of the last one is still in the air.
    f.remaining = 600;
    f.lines.hush();
    expect(f.hushes()).toBe(1);
  });

  test('a stop by the person with nothing waiting or sounding (speech won over the work) still tells the machine it was the person', () => {
    const f = fake();
    const t = track();
    f.lines.say({ id: 'Done.', text: 'Done.', kind: 'first' }, t.ended('Done.'));
    f.lines.onSpeech(heard(0, 'started'));
    f.lines.onSpeech(heard(0, 'finished'));
    f.remaining = 0;
    f.tick();
    f.lines.hush();
    // One person's hush: the machine knows the page stopped this turn, so a bare "Stop." in it is stop and wait.
    expect(f.hushes()).toBe(1);
    // A line already played out is not taken back.
    expect(t.outcomes).toEqual({ 'Done.': 'played' });
  });

  test('when the panel goes away nothing stays polled, and what had not played is told as unplayed', () => {
    const f = fake();
    const t = track();
    f.lines.say({ id: 'First.', text: 'First.', kind: 'first' }, t.ended('First.'));
    expect(f.polling()).toBe(true);
    f.lines.dispose();
    expect(f.polling()).toBe(false);
    expect(t.outcomes).toEqual({ 'First.': 'unplayed' });
    expect(f.active).toEqual([true, false]);
    // A second dispose is harmless.
    f.lines.dispose();
    expect(f.active).toEqual([true, false]);
  });
});

describe('V4 on arrival: a newer line takes back a stale progress line the moment it arrives', () => {
  test('progress known before the newer line came is dropped when it arrives, with no later tool call', () => {
    const f = fake();
    const t = track();
    f.lines.say({ id: 'First.', text: 'First.', kind: 'first' }, t.ended('First.'));
    f.lines.say({ id: 'Step one.', text: 'Step one.', kind: 'line' }, t.ended('Step one.'));
    // The ferret used a tool after step one: it is known to be progress, but nothing newer is behind it yet.
    f.lines.outdate(['Step one.']);
    expect(f.dropped).toEqual([]);
    f.lines.say({ id: 'Step two.', text: 'Step two.', kind: 'line' }, t.ended('Step two.'));
    // No second call to `outdate`: the arrival alone takes it back.
    expect(f.dropped).toEqual([1]);
    expect(t.outcomes).toEqual({ 'Step one.': 'dropped' });
  });

  test('never the first line, a line being heard, or a line nobody called progress', () => {
    const f = fake();
    f.lines.say({ id: 'First.', text: 'First.', kind: 'first' }, noop);
    f.lines.outdate(['First.']);
    f.lines.say({ id: 'Step one.', text: 'Step one.', kind: 'line' }, noop);
    f.lines.outdate(['Step one.']);
    f.lines.onSpeech(heard(1, 'started'));
    f.lines.say({ id: 'Step two.', text: 'Step two.', kind: 'line' }, noop);
    f.lines.say({ id: 'Result.', text: 'Result.', kind: 'line' }, noop);
    expect(f.dropped).toEqual([]);
  });

  test('the newest line is never taken back by its own arrival', () => {
    const f = fake();
    f.lines.say({ id: 'First.', text: 'First.', kind: 'first' }, noop);
    f.lines.say({ id: 'Step one.', text: 'Step one.', kind: 'line' }, noop);
    f.lines.outdate(['Step one.']);
    f.lines.say({ id: 'Result.', text: 'Result.', kind: 'line' }, noop);
    expect(f.dropped).toEqual([1]);
    expect(f.spoken.map(each => each.text)).toEqual(['First.', 'Step one.', 'Result.']);
  });
});

describe('the tab goes to the background: a line waiting or playing stops like a reading does', () => {
  test('a plain hush (no cut, no person), what waited is told as hushed (said, never replayed), and it goes quiet', () => {
    const f = fake();
    const t = track();
    f.lines.say({ id: 'First.', text: 'First.', kind: 'first' }, t.ended('First.'));
    f.lines.say({ id: 'Step one.', text: 'Step one.', kind: 'line' }, t.ended('Step one.'));
    f.lines.onSpeech(heard(0, 'started'));
    f.lines.quiet();
    expect(f.plainHushes()).toBe(1);
    expect(f.hushes()).toBe(0); // never a person's stop: the ferret is told nothing
    expect(t.outcomes).toEqual({ 'First.': 'hushed', 'Step one.': 'hushed' });
    expect(f.active).toEqual([true, false]);
    expect(f.polling()).toBe(false);
  });

  test('with nothing waiting or playing it does nothing (a reading it does not own is not hushed twice)', () => {
    const f = fake();
    f.lines.quiet();
    expect(f.plainHushes()).toBe(0);
    f.lines.say({ id: 'First.', text: 'First.', kind: 'first' }, noop);
    f.lines.quiet();
    f.lines.quiet();
    expect(f.plainHushes()).toBe(1);
  });
});

describe('the stop while sound is still draining', () => {
  test('a later piece fails after earlier sound was handed over: the hide still hushes what is draining', () => {
    const f = fake();
    const t = track();
    // One line cut to two pieces: the first is made and handed to the player, the second fails in the same frame.
    f.lines.say({ id: 'Long.', text: 'First piece.|Second piece.', kind: 'first' }, t.ended('Long.'));
    f.lines.onSpeech(heard(0, 'started'));
    f.remaining = 900;
    f.lines.onSpeech(heard(0, 'finished'));
    f.lines.onSpeech({ id: 1, event: 'failed', code: 'reply_voice_absent' });
    expect(t.outcomes).toEqual({ 'Long.': 'failed' });
    // The queue is empty, but the first piece is still sounding.
    f.lines.quiet();
    expect(f.plainHushes()).toBe(1);
    expect(f.hushes()).toBe(0);
  });

  test('with no sound left and nothing queued it still hushes nothing', () => {
    const f = fake();
    f.lines.say({ id: 'One.', text: 'One.', kind: 'first' }, noop);
    f.lines.onSpeech(heard(0, 'finished'));
    f.tick();
    f.lines.quiet();
    expect(f.plainHushes()).toBe(0);
  });
});

describe('live lines: one voice across a reopened stream and late sound', () => {
  test('a line said while there is no stream, with the voice ready, is accepted and sent once the stream is back', () => {
    const f = fake({ streamOpen: false });
    const t = track();
    expect(f.lines.say({ id: 'Gap.', text: 'Gap.', kind: 'first' }, t.ended('Gap.'))).toBe(true);
    expect(f.spoken).toEqual([]);
    // Nothing is playing for a line that has not been sent.
    expect(f.active).toEqual([]);
    // The panel opens the next stream: the old lines hand over what waited, and the new ones say it.
    const waiting = f.lines.takePending();
    expect(waiting.map(each => each.line.text)).toEqual(['Gap.']);
    f.setStream(true);
    const next = fake();
    next.lines.adopt(waiting);
    expect(next.spoken).toEqual([{ id: 0, text: 'Gap.' }]);
    expect(t.outcomes).toEqual({});
    next.lines.onSpeech(heard(0, 'started'));
    next.lines.onSpeech(heard(0, 'finished'));
    next.tick();
    expect(t.outcomes).toEqual({ 'Gap.': 'played' });
  });

  test('at most 32 lines wait for a stream: the oldest past it is told dropped', () => {
    const f = fake({ streamOpen: false });
    const t = track();
    for (let at = 0; at < 33; at += 1)
      f.lines.say({ id: `L${at}`, text: `Line ${at}.`, kind: 'line' }, t.ended(`L${at}`));
    expect(t.outcomes).toEqual({ L0: 'dropped' });
    expect(f.lines.takePending()).toHaveLength(32);
  });

  test('a line that waited for a stream and the panel then leaves for good is told unplayed by whoever holds it, and a hush drops it', () => {
    const f = fake({ streamOpen: false });
    const t = track();
    f.lines.say({ id: 'Gap.', text: 'Gap.', kind: 'first' }, t.ended('Gap.'));
    f.lines.hush();
    expect(t.outcomes).toEqual({ 'Gap.': 'dropped' });
  });

  test('a line with no sound after 1.5 s is told waiting; its first sound clears it, and it is never ended by lateness', () => {
    const f = fake();
    const t = track();
    f.lines.say({ id: 'Slow.', text: 'Slow.', kind: 'first' }, t.ended('Slow.'));
    expect(f.waits).toEqual([]);
    f.timeUp();
    expect(f.waits).toEqual([true]);
    expect(t.outcomes).toEqual({});
    expect(f.dropped).toEqual([]);
    f.lines.onSpeech(heard(0, 'started'));
    expect(f.waits).toEqual([true, false]);
  });

  test('a waiting line that is taken back clears the waiting', () => {
    const f = fake();
    f.lines.say({ id: 'A.', text: 'A.', kind: 'first' }, noop);
    f.lines.say({ id: 'B.', text: 'B.', kind: 'line' }, noop);
    f.timeUp();
    expect(f.waits).toEqual([true]);
    f.lines.hush();
    expect(f.waits).toEqual([true, false]);
  });
});

describe('live lines: a stream that goes away before a line is heard', () => {
  test('a line handed to a stream that went away before it played (a retry that never opened) waits for the next stream, whole', () => {
    const f = fake();
    const t = track();
    f.lines.say({ id: 'All done.', text: 'All done.', kind: 'first' }, t.ended('All done.'));
    expect(f.spoken).toEqual([{ id: 0, text: 'All done.' }]);
    // The stream closes before it opened: nothing of the line was heard, and nothing is told.
    const waiting = f.lines.takePending();
    f.lines.dispose();
    expect(waiting.map(each => each.line.text)).toEqual(['All done.']);
    expect(t.outcomes).toEqual({});
    const next = fake();
    next.lines.adopt(waiting);
    expect(next.spoken).toEqual([{ id: 0, text: 'All done.' }]);
    next.lines.onSpeech(heard(0, 'started'));
    next.lines.onSpeech(heard(0, 'finished'));
    next.tick();
    expect(t.outcomes).toEqual({ 'All done.': 'played' });
  });

  test('later lines whose sound was already here and had not played are said by the next stream, whole and once', () => {
    let at: { id: number; samples: number } | undefined;
    let nextId = 0;
    const lines = createLiveLines({
      stream: () => ({
        speak: (text: string) => [{ id: nextId++, text }],
        drop: noop,
        interrupt: noop,
        hush: noop,
      }),
      replyState: () => 'ready',
      player: { remainingMs: () => 2_000, position: () => at },
      onMark: noop,
      every: () => noop,
      after: () => noop,
    });
    const t = track();
    for (const [index, text] of ['Fix the build now.', 'Then run it.', 'Then stop.'].entries())
      lines.say({ id: 'ABC'[index] as string, text, kind: 'line' }, t.ended('ABC'[index] as string));
    lines.onWords({ id: 0, offset: 0, text: 'Fix the build now.', wordsMs: [0, 200, 400, 600] });
    for (const id of [0, 1, 2]) {
      lines.onSpeech(heard(id, 'started'));
      lines.onSpeech(heard(id, 'finished'));
    }
    at = { id: 0, samples: 450 * 16 };
    lines.onStreamCut({ through: -1, into: at });
    const waiting = lines.takePending();
    lines.dispose();
    expect(waiting.map(each => each.line.text)).toEqual(['now.', 'Then run it.', 'Then stop.']);
    expect(t.outcomes).toEqual({});
  });

  test('the line the ears were in goes on from the word after the last one heard; a line heard before it is played', () => {
    let at: { id: number; samples: number } | undefined;
    let tick: (() => void) | undefined;
    let nextId = 0;
    const lines = createLiveLines({
      stream: () => ({
        speak: (text: string) => [{ id: nextId++, text }],
        drop: noop,
        interrupt: noop,
        hush: noop,
      }),
      replyState: () => 'ready',
      player: { remainingMs: () => 1_000, position: () => at },
      onMark: noop,
      every: fn => {
        tick = fn;
        return () => {
          tick = undefined;
        };
      },
      after: () => noop,
    });
    const t = track();
    lines.say({ id: 'A', text: 'Heard to the end.', kind: 'first' }, t.ended('A'));
    lines.say({ id: 'B', text: 'Fix the build now.', kind: 'line' }, t.ended('B'));
    lines.say({ id: 'C', text: 'Then run it.', kind: 'line' }, t.ended('C'));
    lines.onSpeech(heard(0, 'started'));
    lines.onSpeech(heard(0, 'finished'));
    lines.onSpeech(heard(1, 'started'));
    lines.onWords({ id: 1, offset: 0, text: 'Fix the build now.', wordsMs: [0, 200, 400, 600] });
    // The ears are on "build" when the stream goes away.
    at = { id: 1, samples: 450 * 16 };
    tick?.();
    const waiting = lines.takePending();
    lines.dispose();
    expect(waiting.map(each => each.line.text)).toEqual(['now.', 'Then run it.']);
    expect(t.outcomes).toEqual({ A: 'played' });
  });
});
