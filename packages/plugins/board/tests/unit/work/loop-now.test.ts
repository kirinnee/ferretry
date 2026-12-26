import { describe, expect, test } from 'bun:test';
import type { LoopNow } from '../../../contract/index.ts';
import { callNameOf, LoopNowBoard, nowWords } from '../../../daemon/lib/work/loop-now.ts';

/** The state of one task's loop as Loops tells it: the WHOLE present state, never a difference. */
const told = (over: Partial<LoopNow> & Pick<LoopNow, 'now'>): LoopNow => ({
  task: 'F1',
  generation: 1,
  loop: 'today',
  at: '2026-12-24T22:00:00.000Z',
  ...over,
});
const names = (known: Readonly<Record<string, string>>) => (ferret: string) => known[ferret];
const nobody = names({});

describe('the words of a loop state', () => {
  test('a round says which one, of how many, and who works in it, by name', () => {
    expect(
      nowWords(
        { kind: 'working', round: 2, of: 6, role: 'reviewer', ferrets: ['my0abc-1'] },
        names({ 'my0abc-1': 'Nova' }),
      ),
    ).toBe('Round 2 of 6. Nova reviews');
    expect(
      nowWords(
        { kind: 'working', round: 1, of: 1, role: 'builder', ferrets: ['my0abc-2'] },
        names({ 'my0abc-2': 'Theo' }),
      ),
    ).toBe('Round 1. Theo builds');
  });

  test('the checks have no name; a ferret with no name is left out, never shown by its id', () => {
    expect(nowWords({ kind: 'working', round: 3, of: 6, role: 'checks', ferrets: [] }, nobody)).toBe(
      'Round 3 of 6. Checks run',
    );
    const words = nowWords({ kind: 'working', round: 2, of: 6, role: 'reviewer', ferrets: ['my0abc-1'] }, nobody);
    expect(words).toBe('Round 2 of 6. A reviewer reviews');
    expect(words).not.toContain('my0abc');
  });

  test('two ferrets are both named; an unknown role does not break the card', () => {
    expect(
      nowWords(
        { kind: 'working', round: 2, of: 4, role: 'reviewer', ferrets: ['a', 'b'] },
        names({ a: 'Nova', b: 'Theo' }),
      ),
    ).toBe('Round 2 of 4. Nova and Theo review');
    expect(
      nowWords(
        { kind: 'working', round: 1, of: 4, role: 'builder', ferrets: ['a', 'b', 'c'] },
        names({ a: 'Ann', b: 'Bo', c: 'Cy' }),
      ),
    ).toBe('Round 1 of 4. Ann, Bo and Cy build');
    expect(nowWords({ kind: 'working', round: 2, of: 6, role: 'astrologer', ferrets: ['a'] }, nobody)).toBe(
      'Round 2 of 6 runs',
    );
  });

  test('an open seat is never said as work: it waits for something or comes next', () => {
    const seat: Extract<LoopNow['now'], { kind: 'working' }> = {
      kind: 'working',
      round: 1,
      of: 5,
      role: 'builder',
      ferrets: [],
    };
    expect(nowWords({ ...seat, waitsFor: 'a free place for one more ferret' }, nobody)).toBe(
      'Round 1 of 5. Waits for a free place for one more ferret',
    );
    expect(nowWords(seat, nobody)).toBe('Round 1 of 5. The builder comes next');
    expect(nowWords({ ...seat, role: 'reviewer' }, nobody)).toBe('Round 1 of 5. A reviewer comes next');
    expect(nowWords({ ...seat, role: 'redesign', waitsFor: 'the loops to go on' }, nobody)).toBe(
      'Round 1 of 5. Waits for the loops to go on',
    );
    // a dampener or a checkpointer that still waits for its place does not work yet
    expect(nowWords({ ...seat, role: 'dampener', waitsFor: 'memory: you are next' }, nobody)).toBe(
      'Round 1 of 5. Waits for memory: you are next',
    );
    expect(nowWords({ ...seat, role: 'checkpointer' }, nobody)).toBe('Round 1 of 5. The checkpointer comes next');
    // a reason that names an id is not said; the judge has no seat and says what it did
    expect(nowWords({ ...seat, waitsFor: 'the lead mx000000-00000000' }, nobody)).toBe(
      'Round 1 of 5. The builder comes next',
    );
    expect(nowWords({ ...seat, role: 'judge' }, nobody)).toBe('Round 1 of 5. The judge judges it');
    // a ferret that sits there but has no name still works
    expect(nowWords({ ...seat, ferrets: ['x'] }, nobody)).toBe('Round 1 of 5. The builder builds');
  });

  test('"of N" stands only when the loop handed over its own cap; else the card says only which round', () => {
    const base: Extract<LoopNow['now'], { kind: 'working' }> = {
      kind: 'working',
      round: 2,
      role: 'reviewer',
      ferrets: ['a'],
    };
    expect(nowWords({ ...base, of: 3 }, names({ a: 'Nova' }))).toBe('Round 2 of 3. Nova reviews');
    expect(nowWords(base, names({ a: 'Nova' }))).toBe('Round 2. Nova reviews');
    expect(nowWords({ ...base, role: 'builder', ferrets: [] }, nobody)).toBe('Round 2. The builder comes next');
  });

  test('many workers are counted, and a line too long for the card is cut at a word', () => {
    const many = ['a', 'b', 'c', 'd', 'e'];
    expect(
      nowWords(
        { kind: 'working', round: 2, of: 6, role: 'reviewer', ferrets: many },
        names({ a: 'Nova', b: 'Theo', c: 'Ann', d: 'Bo', e: 'Cy' }),
      ),
    ).toBe('Round 2 of 6. Nova, Theo and 3 more review');
    const long = nowWords({ kind: 'ended', how: 'passed', words: `Passed. ${'word '.repeat(100)}` }, nobody);
    expect(long.length).toBeLessThanOrEqual(280);
    expect(long.endsWith('…')).toBe(true);
    expect(long).not.toContain('wor…');
  });

  test('the checkpointer and the redesign say what they really do', () => {
    expect(
      nowWords({ kind: 'working', round: 3, of: 6, role: 'checkpointer', ferrets: ['a'] }, names({ a: 'Nova' })),
    ).toBe('Round 3 of 6. Nova checks whether it is worth going on');
    expect(nowWords({ kind: 'working', round: 2, of: 6, role: 'redesign', ferrets: ['a'] }, nobody)).toBe(
      'Round 2 of 6. The designer checks whether the design is right',
    );
  });

  test('the name is spelled as every reader spells it, and an id or the placeholder is no name', () => {
    expect(callNameOf('nova', 'f1')).toBe('Nova');
    expect(callNameOf('ms-98', 'f1')).toBe('Ms-98');
    expect(callNameOf('', 'f1')).toBeUndefined();
    expect(callNameOf('interactive', 'f1')).toBeUndefined();
    expect(callNameOf('f1', 'f1')).toBeUndefined();
    expect(callNameOf('mx000000-00000000', 'other')).toBeUndefined();
  });

  test('an ended loop whose sentence names a task or a session says it plainly: a card has no ids', () => {
    expect(nowWords({ kind: 'ended', how: 'stopped', words: 'F12 is parked' }, nobody)).toBe('The loop stopped');
    expect(nowWords({ kind: 'ended', how: 'asked', words: 'Waiting on &F9' }, nobody)).toBe('The loop stopped');
    expect(nowWords({ kind: 'ended', how: 'passed', words: 'my0abcde-12ab34cd passed' }, nobody)).toBe(
      'The loop passed',
    );
    expect(
      nowWords({ kind: 'ended', how: 'stopped', words: 'the lead mx000000-00000000 no longer exists' }, nobody),
    ).toBe('The loop stopped');
    expect(nowWords({ kind: 'ended', how: 'passed', words: 'Passed in F rounds' }, nobody)).toBe('Passed in F rounds');
  });

  test('the loop began, and the loop ended in Loops’s own sentence', () => {
    expect(nowWords({ kind: 'began' }, nobody)).toBe('The loop began');
    expect(nowWords({ kind: 'ended', how: 'passed', words: 'Passed in 3 rounds' }, nobody)).toBe('Passed in 3 rounds');
  });
});

describe('what the Board holds of the loops', () => {
  test('the line follows the newest state: a loop began, a round runs, it ended', () => {
    const board = new LoopNowBoard();
    board.apply(told({ now: { kind: 'began' } }), nobody);
    expect(board.line('F1')).toBe('The loop began');
    board.apply(
      told({ at: '2026-12-24T22:05:00.000Z', now: { kind: 'ended', how: 'stopped', words: 'Stopped' } }),
      nobody,
    );
    expect(board.line('F1')).toBe('Stopped');
    expect(board.line('F2')).toBeUndefined();
  });

  test('an older generation, or the same one told earlier, never overwrites a newer one; the same state twice is no change', () => {
    const board = new LoopNowBoard();
    const second = told({
      generation: 2,
      at: '2026-12-24T22:10:00.000Z',
      now: { kind: 'working', round: 1, of: 3, role: 'checks', ferrets: [] },
    });
    expect(board.apply(second, nobody)).toBe(true);
    expect(board.apply(second, nobody)).toBe(false);
    expect(board.apply(told({ generation: 1, at: '2026-12-24T23:00:00.000Z', now: { kind: 'began' } }), nobody)).toBe(
      false,
    );
    expect(board.apply({ ...second, at: '2026-12-24T22:00:00.000Z', now: { kind: 'began' } }, nobody)).toBe(false);
    expect(board.line('F1')).toBe('Round 1 of 3. Checks run');
    expect(board.apply({ ...second, generation: 3, now: { kind: 'began' } }, nobody)).toBe(true);
  });

  test('a newer state with the same words is kept but announces nothing, so no card is written for it', () => {
    const board = new LoopNowBoard();
    expect(board.apply(told({ now: { kind: 'began' } }), nobody)).toBe(true);
    expect(board.apply(told({ at: '2026-12-24T22:20:00.000Z', now: { kind: 'began' } }), nobody)).toBe(false);
    const round: Extract<LoopNow['now'], { kind: 'working' }> = {
      kind: 'working',
      round: 1,
      of: 3,
      role: 'checks',
      ferrets: [],
    };
    expect(board.apply(told({ at: '2026-12-24T22:30:00.000Z', now: round }), nobody)).toBe(true);
    // the same round told again with another ferret list: the words are the same
    expect(board.apply(told({ at: '2026-12-24T22:40:00.000Z', now: { ...round, ferrets: ['x'] } }), nobody)).toBe(
      false,
    );
    // a new round: new words
    expect(board.apply(told({ at: '2026-12-24T22:50:00.000Z', now: { ...round, round: 2 } }), nobody)).toBe(true);
  });

  test('the whole answer names the loops that are; what it does not name, and was held before it was asked, has no loop', () => {
    const board = new LoopNowBoard();
    const asked = Date.parse('2026-12-24T22:30:00.000Z');
    board.apply(told({ task: 'F1', at: '2026-12-24T22:00:00.000Z', now: { kind: 'began' } }), nobody);
    board.apply(told({ task: 'F2', at: '2026-12-24T22:00:00.000Z', now: { kind: 'began' } }), nobody);
    // pushed AFTER the answer was asked for: kept
    board.apply(told({ task: 'F3', at: '2026-12-24T22:40:00.000Z', now: { kind: 'began' } }), nobody);
    const changed = board.applyAll(
      [told({ task: 'F2', at: '2026-12-24T22:25:00.000Z', now: { kind: 'ended', how: 'passed', words: 'Passed' } })],
      asked,
      nobody,
    );
    expect([...changed].sort()).toEqual(['F1', 'F2']);
    expect(board.line('F1')).toBeUndefined();
    expect(board.line('F2')).toBe('Passed');
    expect(board.line('F3')).toBe('The loop began');
  });

  test('an answer with nothing in it (Loops answered, no loop) leaves no line of what was held before it was asked', () => {
    const board = new LoopNowBoard();
    board.apply(told({ now: { kind: 'began' } }), nobody);
    expect(board.applyAll([], Date.parse('2026-12-24T22:30:00.000Z'), nobody)).toEqual(['F1']);
    expect(board.line('F1')).toBeUndefined();
  });
});
