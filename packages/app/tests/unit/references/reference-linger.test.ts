import { describe, expect, test } from 'bun:test';
import { createReferenceAnswers, type ReferenceProof } from '../../../src/index.ts';

/** Timers a test moves by hand: nothing here waits. */
const fakeTimers = () => {
  let now = 0;
  let next = 1;
  const pending = new Map<number, { at: number; run: () => void }>();
  return {
    set: (run: () => void, ms: number) => {
      const id = next++;
      pending.set(id, { at: now + ms, run });
      return id;
    },
    clear: (id: unknown) => void pending.delete(id as number),
    advance: (ms: number) => {
      now += ms;
      for (const [id, timer] of [...pending]) {
        if (timer.at > now) continue;
        pending.delete(id);
        timer.run();
      }
    },
    waiting: () => pending.size,
  };
};

const skills = (events: string[]): ReferenceProof => ({
  scope: 'ferret',
  subscribe: () => () => undefined,
  watch: () => {
    events.push('watch');
    return () => events.push('release');
  },
  prove: key => (key === 'deploy' ? { key, state: 'open' } : undefined),
  open: () => undefined,
});

describe('a kind stays watched while the text that holds it is being written (B2)', () => {
  test('one text growing twenty times is one watch and no release, and its link never turns into text', () => {
    const timers = fakeTimers();
    const events: string[] = [];
    const answers = createReferenceAnswers({ skill: skills(events) }, 'f1', timers);
    let release = answers.demand('run /deploy');
    const first = answers.keyFor('run /deploy');
    for (let piece = 0; piece < 20; piece += 1) {
      release();
      const text = `run /deploy ${'and more words '.repeat(piece + 1)}`;
      release = answers.demand(text);
      expect(answers.keyFor(text)).toBe(first);
    }
    expect(events).toEqual(['watch']);
    release();
    expect(events).toEqual(['watch']);
    expect(timers.waiting()).toBe(1);
  });

  test('the read is given back thirty seconds after the last text goes, not before', () => {
    const timers = fakeTimers();
    const events: string[] = [];
    const answers = createReferenceAnswers({ skill: skills(events) }, 'f1', timers);
    answers.demand('run /deploy')();
    timers.advance(29_999);
    expect(events).toEqual(['watch']);
    timers.advance(1);
    expect(events).toEqual(['watch', 'release']);
    expect(timers.waiting()).toBe(0);
  });

  test('wanted again within the thirty seconds cancels the release, and a later one starts the thirty over', () => {
    const timers = fakeTimers();
    const events: string[] = [];
    const answers = createReferenceAnswers({ skill: skills(events) }, 'f1', timers);
    answers.demand('run /deploy')();
    timers.advance(20_000);
    const again = answers.demand('also /deploy');
    timers.advance(60_000);
    expect(events).toEqual(['watch']);
    again();
    timers.advance(29_999);
    expect(events).toEqual(['watch']);
    timers.advance(1);
    expect(events).toEqual(['watch', 'release']);
    answers.demand('and /deploy')();
    expect(events).toEqual(['watch', 'release', 'watch']);
  });
});
