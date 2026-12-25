import { describe, expect, test } from 'bun:test';
import { MAX_ROUTING_PROMPT_CHARS, type PackModelOption } from '../../../contract/index.ts';
import { autoSentence, checkModel, chooseModel, unreadSentence } from '../../../daemon/lib/choose.ts';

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

/** The model check of a ferret's start: the recommendation is advice; a reason goes past it, a "never" does not. */
describe('the model check of a ferret’s start', () => {
  const rows = [
    option('a', { named: 1, command: 'fy new --runtime a-rt --model a' }),
    option('b', { named: 2, command: 'fy new --runtime b-rt --model b' }),
    option('c', {
      named: 3,
      ready: false,
      refusal: { code: 'no-quota', message: 'its login is out of quota' } as never,
    }),
    option('z', { command: 'fy new --runtime z-rt --model z' }),
    option('astra', { forbidden: true }),
  ];
  const check = (input: Parameters<typeof checkModel>[1]) => checkModel(rows, input, 'fy');

  test('a model the rule names and that is ready fits, by id or label and in any case; --auto-ready ones all fit, not only the first', () => {
    expect(check({ by: 'ferret', model: 'a' })).toEqual({ ok: true });
    expect(check({ by: 'ferret', model: 'B' })).toEqual({ ok: true });
    expect(check({ by: 'ferret', model: 'b', runtime: 'b-rt' })).toEqual({ ok: true });
  });

  test('a start that names no model is answered with the recommended command, ready to run, and how to go past it', () => {
    const verdict = check({ by: 'ferret' });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.sentence).toContain('names no model');
    expect(verdict.sentence).toContain('fy new --runtime a-rt --model a');
    expect(verdict.sentence).toContain('--bypass "<reason>"');
  });

  test('a model the rule does not name says so, and WHY the other one is recommended', () => {
    const verdict = check({ by: 'ferret', model: 'z' });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.sentence).toContain('Z is not a model the routing rule recommends');
    expect(verdict.sentence).toContain('Recommended: A');
    expect(verdict.sentence).toContain('the rule as it stands');
  });

  test('a model the rule names but whose login is empty says that is the reason', () => {
    const verdict = check({ by: 'ferret', model: 'c' });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.sentence).toContain('its login is out of quota');
  });

  test('with a reason it goes on at once and the reason is kept as typed (trimmed): asked, recommended and why', () => {
    expect(check({ by: 'ferret', model: 'z', bypass: '  the small ones cannot read images  ' })).toEqual({
      ok: true,
      bypassed: { asked: 'Z', recommended: 'A', reason: 'the small ones cannot read images' },
    });
    expect(check({ by: 'ferret', bypass: 'I need none of them' })).toEqual({
      ok: true,
      bypassed: { recommended: 'A', reason: 'I need none of them' },
    });
  });

  test('an empty reason, or spaces, is asked again and says so', () => {
    for (const bypass of ['', '   ']) {
      const verdict = check({ by: 'ferret', model: 'z', bypass });
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.sentence).toContain('needs a reason in words');
    }
  });

  test('a model the rule forbids is NOT opened by a reason: the answer names what is allowed', () => {
    const verdict = check({ by: 'ferret', model: 'astra', bypass: 'I really want it' });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.sentence).toContain('no reason opens that');
    expect(verdict.sentence).not.toContain('--bypass "');
    expect(verdict.sentence).toContain('Allowed now: A, B');
  });

  test('when nothing the rule names is ready the answer says so and a reason is the way on', () => {
    const none = [option('a', { named: 1, ready: false }), option('z')];
    const stopped = checkModel(none, { by: 'ferret', model: 'z' }, 'fy');
    expect(stopped.ok).toBe(false);
    if (!stopped.ok) expect(stopped.sentence).toContain('no model the rule names is ready now');
    expect(checkModel(none, { by: 'ferret', model: 'z', bypass: 'only this one has the tool' }, 'fy')).toEqual({
      ok: true,
      bypassed: { asked: 'Z', reason: 'only this one has the tool' },
    });
  });

  test('a rule that names no model checks nothing', () => {
    expect(checkModel([option('a'), option('z')], { by: 'ferret', model: 'z' }, 'fy')).toEqual({ ok: true });
    expect(checkModel([option('a'), option('z')], { by: 'ferret' }, 'fy')).toEqual({ ok: true });
  });
});
