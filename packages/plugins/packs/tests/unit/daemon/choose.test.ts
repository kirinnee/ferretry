import { describe, expect, test } from 'bun:test';
import { MAX_ROUTING_PROMPT_CHARS, type PackModelOption } from '../../../contract/index.ts';
import { autoSentence, chooseModel, unreadSentence } from '../../../daemon/lib/choose.ts';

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

  test('a first name that cannot run is said to be passed over, with its own reason, and a ready first name says nothing of it', () => {
    const refused = option('a', {
      named: 1,
      ready: false,
      refusal: { code: 'not_logged_in', message: 'a-rt needs signing in.' },
    });
    const answer = choose([refused, option('b', { named: 2 }), option('c', { named: 3 })]);
    expect(answer).toMatchObject({
      ok: true,
      model: 'b',
      why: 'Chosen: B on b-rt: the first ready model the routing prompt names. Passed over: A (a-rt needs signing in).',
      alternatives: [
        {
          model: 'c',
          why: 'Chosen: C on c-rt: the next ready model the routing prompt names. Passed over: A (a-rt needs signing in).',
        },
      ],
    });
    // Two passed over are said in the order the prompt names them, whatever order the rows come in.
    const two = choose([
      option('b', { named: 2, ready: false, refusal: { code: 'not_logged_in', message: 'b-rt needs signing in.' } }),
      option('a', { named: 1, ready: false, refusal: { code: 'not_logged_in', message: 'a-rt needs signing in.' } }),
      option('c', { named: 3 }),
    ]);
    expect(two).toMatchObject({
      ok: true,
      why: 'Chosen: C on c-rt: the first ready model the routing prompt names. Passed over: A (a-rt needs signing in); B (b-rt needs signing in).',
    });
    // A refusal with no message still says the model was passed over, and a forbidden or unnamed one never is.
    const bare = choose([
      option('a', { named: 1, ready: false }),
      option('x', { named: 2, ready: false, forbidden: true }),
      option('y', { ready: false }),
      option('b', { named: 3 }),
    ]);
    expect(bare).toMatchObject({
      ok: true,
      why: 'Chosen: B on b-rt: the first ready model the routing prompt names. Passed over: A (not ready).',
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

  test('a model the prompt names that cannot run: the refusal gives its own reason', () => {
    const answer = choose([
      option('a', { named: 1, ready: false, refusal: { code: 'not_logged_in', message: 'a-rt needs signing in.' } }),
    ]);
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.sentence).toContain('a-rt needs signing in.');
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

  describe('the sentence shown before a start', () => {
    const none = { models: [], families: [], unknown: [], askFirst: [], askFirstFamilies: [], loose: [], cut: false };
    const preview = (available: readonly PackModelOption[], bans: Parameters<typeof autoSentence>[2] = none) =>
      autoSentence(available, { by: 'owner' }, bans);

    test('names the models it will try, in the prompt’s order, and what it never uses', () => {
      const shown = preview([option('b', { named: 2 }), option('a', { named: 1 }), option('z')], {
        models: [{ label: 'Model C' } as never],
        families: ['astra'],
        unknown: ['old-y-9'],
        askFirst: [],
        askFirstFamilies: [],
        loose: [],
        cut: false,
      });
      expect(shown).toEqual({
        ready: true,
        sentence:
          'Auto will use A, then B. Never: Model C, the Astra family. Not understood: "old-y-9" (no such model here).',
      });
    });

    test('a model tied to the owner’s yes is never taken, and the line says why', () => {
      const shown = preview([option('a', { named: 1 })], {
        ...none,
        askFirst: [{ id: 'astra', label: 'GPT-6 Astra' } as never],
        askFirstFamilies: ['opal'],
      });
      expect(shown.sentence).toBe(
        'Auto will use A. GPT-6 Astra: the prompt asks for your yes first, so Auto does not take it. the Opal family: the prompt asks for your yes first, so Auto does not take it.',
      );
    });

    test('a prompt longer than it is read is no start, with the way on; a named model is not touched', () => {
      const long = { ...none, cut: true };
      const words = `The prompt is longer than ${MAX_ROUTING_PROMPT_CHARS.toLocaleString('en-US')} characters, so Auto cannot read all of it. Shorten it, or name a model.`;
      expect(preview([option('a', { named: 1 })], long)).toEqual({ ready: false, sentence: words });
      expect(unreadSentence(long, { by: 'owner' })).toBe(words);
      expect(unreadSentence(long, { by: 'owner', model: 'a' })).toBeUndefined();
      expect(unreadSentence(none, { by: 'owner' })).toBeUndefined();
    });

    test('a condition tied to no model is told, and Auto starts nothing; a named model is not touched', () => {
      const loose = { ...none, loose: ['ask me first'] };
      const words =
        'Not understood: "ask me first" (it ties to no model), so Auto starts nothing. Say which model it is about, or name a model.';
      expect(preview([option('a', { named: 1 })], loose)).toEqual({ ready: false, sentence: words });
      expect(unreadSentence(loose, { by: 'owner' })).toBe(words);
      expect(unreadSentence(loose, { by: 'owner', model: 'a' })).toBeUndefined();
    });

    test('the first name in the sentence is the model that starts (one reading)', () => {
      const available = [option('b', { named: 2 }), option('a', { named: 1 }), option('c')];
      const started = choose(available);
      const shown = preview(available);
      expect(started).toMatchObject({ ok: true, model: 'a' });
      expect(shown.sentence.startsWith('Auto will use A,')).toBe(true);
    });

    test('nothing ready says so in one sentence, and the start refuses too', () => {
      const available = [option('a', { named: 1, ready: false }), option('z')];
      expect(preview(available)).toEqual({ ready: false, sentence: 'Auto finds no ready model.' });
      expect(choose(available)).toMatchObject({ ok: false });
    });

    test('the caller’s model narrows the sentence the way it narrows the start', () => {
      const available = [option('a', { named: 1 }), option('b', { named: 2 })];
      expect(autoSentence(available, { by: 'owner', model: 'b' }, none).sentence).toBe('Auto will use B.');
    });
  });
});
