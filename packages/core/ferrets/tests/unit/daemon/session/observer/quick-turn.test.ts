import { describe, expect, test } from 'bun:test';
import type { TranscriptEvent, TranscriptHarness } from '../../../../../daemon/lib/session/peers/transcript.ts';
import type { TurnObservation, TurnPaneEvidence } from '../../../../../daemon/lib/session/peers/turn.ts';
import { stepTurn, type TurnFacts } from '../../../../../daemon/lib/session/observer/turn.ts';

/**
 * A turn that began and ended between two looks: the recorded turn is `your-turn` before and after, so nothing changes, and what acts at a
 * turn's end (the phone's ring for an item, the agenda's reminder, the Board's check) never heard of it. Times are seconds of one made-up hour.
 */
const T = Date.parse('2026-11-08T10:00:00.000Z');
const stamp = (second: number) => new Date(T + second * 1_000).toISOString();
const base = (second: number, harness: TranscriptHarness = 'claude') => ({ harness, timestamp: stamp(second) });
const asks = (second: number): TranscriptEvent => ({ ...base(second), kind: 'message', role: 'user', text: '' });
const wakes = (second: number): TranscriptEvent => ({
  ...base(second),
  kind: 'message',
  role: 'user',
  text: '',
  inputSource: 'harness',
});
const says = (second: number): TranscriptEvent => ({ ...base(second), kind: 'message', role: 'assistant', text: '' });
const ends = (second: number): TranscriptEvent => ({
  ...base(second),
  kind: 'turn',
  role: 'system',
  state: 'completed',
});
const starts = (second: number): TranscriptEvent => ({
  ...base(second, 'codex'),
  kind: 'turn',
  role: 'system',
  state: 'started',
});
const aborts = (second: number): TranscriptEvent => ({
  ...base(second, 'codex'),
  kind: 'turn',
  role: 'system',
  state: 'aborted',
});
const compacts = (second: number): TranscriptEvent => ({ ...base(second), kind: 'compaction', role: 'system' });
const turn = (second: number): TranscriptEvent[] => [asks(second), says(second + 1), ends(second + 1)];

const PROMPT: TurnPaneEvidence = { working: false, atPrompt: true, permission: false };
const BUSY: TurnPaneEvidence = { working: true, atPrompt: false, permission: false };
const ASKING: TurnPaneEvidence = { working: false, atPrompt: false, permission: true };

interface Look {
  readonly at: number;
  readonly sees: readonly TranscriptEvent[] | undefined;
  readonly pane?: TurnPaneEvidence;
  readonly launched?: number;
}

/** The looks one after another over one document, each change recorded as the host records it: the seconds at which a passed turn was told. */
function toldAt(looks: readonly Look[]): number[] {
  let facts: TurnFacts = { status: 'running', turn: 1, turnState: 'your-turn' };
  let seen: TurnObservation | undefined;
  const told: number[] = [];
  for (const { at, sees, pane = PROMPT, launched } of looks) {
    if (launched !== undefined) facts = { ...facts, launchedAt: stamp(launched) };
    const step = stepTurn(facts, seen, { transcript: sees, pane, nowMs: T + at * 1_000 });
    seen = step.observation;
    if (step.passed !== undefined) told.push(at);
    if (step.change !== undefined) facts = { ...facts, turnState: step.change.to };
  }
  return told;
}

const OLD = turn(-60);

describe('a turn no look saw at work is told once, at the look after it', () => {
  test.each<[string, readonly Look[], readonly number[]]>([
    [
      'a message typed in its own terminal, answered inside the 10 s a quiet ferret waits',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, ...turn(3)] },
        { at: 12, sees: [...OLD, ...turn(3)] },
        { at: 16, sees: [...OLD, ...turn(3)] },
      ],
      [10],
    ],
    [
      'a ferret that wakes by itself when its background job is done',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, wakes(4), says(6), ends(6)] },
        { at: 12, sees: [...OLD, wakes(4), says(6), ends(6)] },
      ],
      [10],
    ],
    [
      'Codex, which writes where a turn starts',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, starts(3), asks(3), says(5), ends(5)] },
        { at: 12, sees: [...OLD, starts(3), asks(3), says(5), ends(5)] },
      ],
      [10],
    ],
    [
      'the first turn of a ferret that had no transcript yet',
      [
        { at: 0, sees: undefined },
        { at: 10, sees: turn(3) },
        { at: 12, sees: turn(3) },
      ],
      [10],
    ],
    [
      'a quick one after a turn that was seen at work with no transcript to read',
      [
        { at: 0, sees: undefined },
        { at: 2, sees: undefined, pane: BUSY },
        { at: 6, sees: undefined },
        { at: 16, sees: [...turn(1), ...turn(9)] },
        { at: 18, sees: [...turn(1), ...turn(9)] },
      ],
      [16],
    ],
    [
      'a message typed while it worked, and read after that turn was over: written with the time it was typed',
      [
        { at: 0, sees: OLD },
        { at: 2, sees: [...OLD, asks(1)], pane: BUSY },
        { at: 4, sees: [...OLD, asks(1), says(3)], pane: BUSY },
        { at: 6, sees: [...OLD, asks(1), says(3), ends(5)] },
        { at: 10, sees: [...OLD, asks(1), says(3), ends(5), asks(4.5), says(8), ends(8)] },
        { at: 12, sees: [...OLD, asks(1), says(3), ends(5), asks(4.5), says(8), ends(8)] },
      ],
      [10],
    ],
    [
      'one after the other, each in a wait of its own',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, ...turn(3)] },
        { at: 20, sees: [...OLD, ...turn(3), ...turn(13)] },
      ],
      [10, 20],
    ],
    [
      'two in one wait are told as one',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, ...turn(3), ...turn(6)] },
        { at: 12, sees: [...OLD, ...turn(3), ...turn(6)] },
      ],
      [10],
    ],
    [
      'a quick one behind an interrupted one',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, starts(2), says(3), aborts(3), ...turn(6)] },
      ],
      [10],
    ],
    [
      'one that ended while a question of the program stood on the screen: when that is gone',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, ...turn(3)], pane: ASKING },
        { at: 12, sees: [...OLD, ...turn(3)] },
        { at: 14, sees: [...OLD, ...turn(3)] },
      ],
      [12],
    ],
  ])('%s', (_name, looks, expected) => {
    expect(toldAt(looks)).toEqual([...expected]);
  });
});

describe('and never a second time, nor for what is no news', () => {
  test.each<[string, readonly Look[]]>([
    [
      'seen at work and then found in the record: its end is told by the change alone',
      [
        { at: 0, sees: OLD },
        { at: 2, sees: [...OLD, asks(1)], pane: BUSY },
        { at: 4, sees: [...OLD, ...turn(1)] },
        { at: 6, sees: [...OLD, ...turn(1)] },
      ],
    ],
    [
      'seen at work, and its end is written only after two looks at its prompt',
      [
        { at: 0, sees: OLD },
        { at: 2, sees: [...OLD, asks(1)], pane: BUSY },
        { at: 4, sees: [...OLD, asks(1), says(3)] },
        { at: 6, sees: [...OLD, asks(1), says(3)] },
        { at: 8, sees: [...OLD, asks(1), says(3), ends(3)] },
      ],
    ],
    [
      'seen at work, and a message that waited was read in the middle of it',
      [
        { at: 0, sees: OLD },
        { at: 2, sees: [...OLD, asks(1)], pane: BUSY },
        { at: 6, sees: [...OLD, asks(1), says(3), asks(4), says(5), ends(5)] },
        { at: 8, sees: [...OLD, asks(1), says(3), asks(4), says(5), ends(5)] },
      ],
    ],
    [
      'the first turn of a new ferret, seen at work, whose transcript is proved to be its own only when it is over',
      [
        { at: 0, sees: undefined },
        { at: 2, sees: undefined, pane: BUSY },
        { at: 4, sees: undefined, pane: BUSY },
        { at: 6, sees: undefined },
        { at: 10, sees: turn(1) },
        { at: 12, sees: turn(1) },
      ],
    ],
    [
      'seen at work while its transcript could not be read for a while',
      [
        { at: 0, sees: OLD },
        { at: 4, sees: undefined, pane: BUSY },
        { at: 8, sees: undefined },
        { at: 10, sees: [...OLD, ...turn(3)] },
        { at: 12, sees: [...OLD, ...turn(3)] },
      ],
    ],
    [
      'the first look after Ferretry started again',
      [
        { at: 0, sees: [...OLD, ...turn(-5)] },
        { at: 2, sees: [...OLD, ...turn(-5)] },
      ],
    ],
    [
      'a turn from before a move or a restart of its program',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, ...turn(3)], launched: 8 },
        { at: 12, sees: [...OLD, ...turn(3)] },
      ],
    ],
    [
      'an interrupted one, as Codex writes it',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, starts(3), asks(3), says(4), aborts(5)] },
        { at: 12, sees: [...OLD, starts(3), asks(3), says(4), aborts(5)] },
      ],
    ],
    [
      'an interrupted one, as Claude leaves it: no end is written',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, asks(3), says(4), asks(5)] },
        { at: 12, sees: [...OLD, asks(3), says(4), asks(5)] },
      ],
    ],
    [
      'a compaction, which Codex writes as a turn of its own',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, starts(3), compacts(5), ends(5)] },
        { at: 12, sees: [...OLD, starts(3), compacts(5), ends(5)] },
      ],
    ],
    [
      'a compaction of Claude, with the words of the command',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [...OLD, compacts(5), wakes(5), wakes(6)] },
        { at: 12, sees: [...OLD, compacts(5), wakes(5), wakes(6)] },
      ],
    ],
    [
      'a cleared chat',
      [
        { at: 0, sees: OLD },
        { at: 10, sees: [wakes(5)] },
        { at: 12, sees: [wakes(5)] },
      ],
    ],
    [
      'a reply that Claude closes twice, one look between',
      [
        { at: 0, sees: OLD },
        { at: 2, sees: [...OLD, asks(1)], pane: BUSY },
        { at: 4, sees: [...OLD, asks(1), says(2), ends(2)] },
        { at: 6, sees: [...OLD, asks(1), says(2), ends(2), says(5), ends(5)] },
      ],
    ],
    [
      'an end that carries no time',
      [
        { at: 0, sees: OLD },
        {
          at: 10,
          sees: [...OLD, { harness: 'claude', kind: 'message', role: 'user', text: '' }, says(4), ends(4)],
        },
      ],
    ],
  ])('%s', (_name, looks) => {
    expect(toldAt(looks)).toEqual([]);
  });

  test('a reply closed twice is told once also when nobody saw it at work', () => {
    const once = [...OLD, asks(3), says(4), ends(4)];
    expect(
      toldAt([
        { at: 0, sees: OLD },
        { at: 10, sees: once },
        { at: 12, sees: [...once, says(11), ends(11)] },
      ]),
    ).toEqual([10]);
  });

  test('a ferret RECORDED at work has its end told by the change, though the look before saw it at its prompt', () => {
    const facts = (turnState: 'working' | 'your-turn'): TurnFacts => ({ status: 'running', turn: 1, turnState });
    const look = (at: number, transcript: readonly TranscriptEvent[]) => ({
      transcript,
      pane: PROMPT,
      nowMs: T + at * 1_000,
    });
    const before = stepTurn(facts('your-turn'), undefined, look(0, OLD)).observation;
    const quick = look(10, [...OLD, ...turn(3)]);
    const recorded = stepTurn(facts('working'), before, quick);
    expect([recorded.passed, recorded.change?.to]).toEqual([undefined, 'your-turn']);
    expect(stepTurn(facts('your-turn'), recorded.observation, quick).passed).toBeUndefined();
    // Alone it is a quick one, and says when it was over.
    expect(stepTurn(facts('your-turn'), before, quick).passed).toBe(T + 4_000);
  });

  test('it says when the turn was over: the last of its ends, and the look itself where none is written', () => {
    const over = (...events: TranscriptEvent[]) => {
      const facts: TurnFacts = { status: 'running', turn: 1, turnState: 'your-turn' };
      const look = (at: number, transcript: readonly TranscriptEvent[]) => ({
        transcript,
        pane: PROMPT,
        nowMs: T + at * 1_000,
      });
      const before = stepTurn(facts, undefined, look(0, OLD)).observation;
      return ((stepTurn(facts, before, look(10, [...OLD, ...events])).passed ?? 0) - T) / 1_000;
    };
    expect(over(asks(3), says(4), ends(4), says(7), ends(7))).toBe(7);
    expect(over(...turn(3), ...turn(6), asks(8))).toBe(7);
    expect(over(asks(3), says(4), { harness: 'claude', kind: 'turn', role: 'system', state: 'completed' })).toBe(10);
  });
});
