import { describe, expect, test } from 'bun:test';
import type { PackModelOption } from '../../../contract/index.ts';
import { chooseModel } from '../../../daemon/lib/choose.ts';

/** `start.choose`: which runtime, model and effort `fy new --auto` starts on. Invented names only. */
const option = (model: string, extra: Partial<PackModelOption> = {}): PackModelOption => ({
  model,
  modelLabel: model.toUpperCase(),
  harness: 'claude-code',
  efforts: ['low', 'high'],
  runtime: `${model}-rt`,
  runtimes: 1,
  ready: true,
  quota: { state: 'plenty', windows: [], summary: '5h 90%' },
  ...extra,
});
const loginOf = (runtime: string): string | undefined => (runtime === 'a-rt' ? 'work' : undefined);
const choose = (available: readonly PackModelOption[], input: Parameters<typeof chooseModel>[1] = { by: 'ferret' }) =>
  chooseModel(available, input, loginOf, 'fy');

describe('which model --auto starts on', () => {
  test('the first ready model the prompt names, by runtime, model and effort, with its login in the why', () => {
    const answer = choose([option('b', { named: 2 }), option('a', { named: 1, effort: 'high' }), option('z')]);
    expect(answer).toEqual({
      ok: true,
      runtime: 'a-rt',
      model: 'a',
      effort: 'high',
      why: 'Chosen: A on a-rt (login work): the first ready model the routing prompt names.',
      alternatives: [
        { runtime: 'b-rt', model: 'b', why: 'Chosen: B on b-rt: the next ready model the routing prompt names.' },
      ],
    });
  });

  test('the others the prompt names follow in its order, each model once, and never an unnamed or forbidden one', () => {
    const answer = choose([
      option('c', { named: 3 }),
      option('a', { named: 1 }),
      option('a', { named: 1, runtime: 'a-other-rt' }),
      option('b', { named: 2 }),
      option('z'),
      option('astra', { forbidden: true }),
    ]);
    expect(answer).toMatchObject({ ok: true, model: 'a' });
    if (answer.ok) expect(answer.alternatives?.map(next => next.model)).toEqual(['b', 'c']);
  });

  test('a model the prompt does not name is never taken, however much quota it has: nothing ready names the way on', () => {
    const answer = choose([option('z'), option('a', { named: 1, ready: false })]);
    expect(answer.ok).toBe(false);
    if (!answer.ok) {
      expect(answer.sentence).toContain('nothing was started');
      expect(answer.sentence).toContain('`fy recommend`');
      expect(answer.sentence).toContain('--runtime');
    }
  });

  test('a model the prompt forbids is never taken, and the refusal says it was left out', () => {
    const answer = choose([option('astra', { forbidden: true })]);
    expect(answer).toMatchObject({ ok: false });
    if (!answer.ok) expect(answer.sentence).toContain('ASTRA');
  });

  test('the caller’s model narrows the offers and is never swapped: a model the prompt does not name is a refusal', () => {
    const available = [option('a', { named: 1 }), option('b', { named: 2 }), option('c')];
    expect(choose(available, { by: 'ferret', model: 'b' })).toMatchObject({ ok: true, model: 'b' });
    expect(choose(available, { by: 'ferret', model: 'B' })).toMatchObject({ ok: true, model: 'b' });
    expect(choose(available, { by: 'ferret', model: 'c' })).toMatchObject({ ok: false });
    expect(choose(available, { by: 'ferret', model: 'nothing-like-it' })).toMatchObject({ ok: false });
  });

  test('the caller’s effort stays the caller’s, and an effort the model does not offer is no match', () => {
    const available = [option('a', { named: 1, effort: 'low' })];
    expect(choose(available, { by: 'ferret', effort: 'high' })).toMatchObject({ ok: true, effort: 'high' });
    expect(choose(available, { by: 'ferret', effort: 'max' })).toMatchObject({ ok: false });
  });

  test('the caller’s harness narrows the offers', () => {
    const available = [option('a', { named: 1, harness: 'codex' }), option('b', { named: 2 })];
    expect(choose(available, { by: 'ferret', harness: 'claude-code' })).toMatchObject({ ok: true, model: 'b' });
  });

  test('nothing listed at all, or a prompt that names no model, is a refusal that says so', () => {
    const none = choose([]);
    const unnamed = choose([option('z')]);
    expect(none).toMatchObject({ ok: false });
    expect(unnamed).toMatchObject({ ok: false });
    if (!none.ok && !unnamed.ok) expect(none.sentence).not.toBe(unnamed.sentence);
  });
});
