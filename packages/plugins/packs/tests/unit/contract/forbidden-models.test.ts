import { describe, expect, test } from 'bun:test';
import {
  MAX_ROUTING_PROMPT_CHARS,
  modelVocabulary,
  namedModels,
  type PackFleetModel,
  promptBans,
} from '../../../contract/index.ts';

/**
 * `fy new --auto` starts only a model the routing prompt names and does NOT forbid. A prompt names a model in a ban
 * ("never any Astra model") as readily as in a wish, so the ban is read out of the sentence. Every prompt here is
 * invented; no owner text is used.
 */
const model = (id: string, label: string): PackFleetModel => ({
  provider: 'acme',
  providerLabel: 'Acme',
  harness: 'claude-code',
  id,
  label,
  tier: 'balanced',
  efforts: ['low', 'high', 'max'],
  runtimes: ['acme-main'],
});
const FLEET = [
  model('big-model', 'Big Model'),
  model('model-a', 'Model A'),
  model('model-b', 'Model B'),
  model('model-c', 'Model C'),
  model('gpt-6.2-sol', 'GPT 6.2 Sol'),
  model('nova-astra-1', 'Nova Astra 1'),
  model('nova-astra-2', 'Nova Astra 2'),
];
const read = (prompt: string) => {
  const named = namedModels(prompt, modelVocabulary(FLEET));
  return {
    allowed: named.filter(entry => entry.forbidden !== true).map(entry => entry.model.id),
    forbidden: named.filter(entry => entry.forbidden === true).map(entry => entry.model.id),
  };
};

describe('which names a routing prompt forbids', () => {
  test.each([
    ['a plain wish names, forbids nothing', 'Everyday: model-a. Chores: model-b.', ['model-a', 'model-b'], []],
    ['"never X or Y" forbids both', 'Use model-a. Never model-b or model-c.', ['model-a'], ['model-b', 'model-c']],
    ['"use X, never Y" forbids Y only', 'Use model-a, never model-b.', ['model-a'], ['model-b']],
    [
      '"never X, Y or Z" forbids all three',
      'Never model-a, model-b or model-c.',
      [],
      ['model-a', 'model-b', 'model-c'],
    ],
    ['"never X, then Y" allows Y', 'Never model-a, then model-b.', ['model-b'], ['model-a']],
    ['"X only, never at max" forbids nothing', 'Planning: big-model only, never at max.', ['big-model'], []],
    [
      '"if no quota, b, then big" allows both',
      'If no quota there, model-b, then big-model.',
      ['model-b', 'big-model'],
      [],
    ],
    ['a dot inside a name does not end the sentence', 'Never use gpt-6.2-sol for chores.', [], ['gpt-6.2-sol']],
    ['"do not use X" forbids X', 'Do not use model-c.', [], ['model-c']],
    ['"X: never" forbids X', 'model-c: never.', [], ['model-c']],
    ['"X is not allowed" forbids X', 'model-b is not allowed. model-a is fine.', ['model-a'], ['model-b']],
    [
      'a FAMILY word names no model of its own, so it forbids none that the prompt did not name',
      'Use model-a. Never any Astra model.',
      ['model-a'],
      [],
    ],
    [
      'a name allowed in one sentence and forbidden in another is forbidden',
      'Chores: model-a. Never model-a for planning.',
      [],
      ['model-a'],
    ],
  ])('%s', (_what, prompt, allowed, forbidden) => {
    expect(read(prompt)).toEqual({ allowed, forbidden });
  });

  test('a family word forbids the family members the prompt also names, spelled out or not', () => {
    const result = read('Chores: nova-astra-1, model-a. Never any Astra model.');
    expect(result.allowed).toEqual(['model-a']);
    expect(result.forbidden).toEqual(['nova-astra-1']);
  });

  // A reading of the same prompts as a person writes them (ximena's table). Names are invented.
  const more = [model('old-x-9', 'Old X 9')];
  const readMore = (prompt: string) => {
    const named = namedModels(prompt, modelVocabulary([...FLEET, ...more]));
    return named.filter(entry => entry.forbidden === true).map(entry => entry.model.id);
  };

  test.each([
    ['a curved apostrophe', 'Don’t use model-b.', ['model-b']],
    ['a colon before the list', 'Never use: model-b, model-c', ['model-b', 'model-c']],
    ['a list on the lines below', 'Never use:\n- model-b\n- model-c\n', ['model-b', 'model-c']],
    ['a bracket inside the list', 'Never model-b (cost), model-c.', ['model-b', 'model-c']],
    ['an ampersand', 'Never model-b & model-c.', ['model-b', 'model-c']],
    ['a name with an effort in the list', 'Never model-b at high or model-c.', ['model-b', 'model-c']],
    ['an unknown name first', 'Never old-x-9, model-b.', ['old-x-9', 'model-b']],
    ['own ban after a colon', 'model-b: do not use', ['model-b']],
    ['own ban in a bracket', 'model-b (never)', ['model-b']],
    ['own ban after a comma', 'model-b, never', ['model-b']],
    ['own ban as "must not be used"', 'model-b must not be used', ['model-b']],
    ['own ban as "forbidden"', 'model-b is forbidden.', ['model-b']],
    ['a family word without any', 'Chores: nova-astra-1. Never Astra models.', ['nova-astra-1']],
    ['the maker as the family', 'Chores: model-a. Never any Acme model.', ['model-a']],
    ['quota is not a ban on the name in it', 'If no model-a quota, model-b.', []],
    ['dont without an apostrophe', 'dont use model-b.', ['model-b']],
    ['stop using', 'Stop using model-b.', ['model-b']],
    ['banned as an opener', 'Banned: model-b, model-c.', ['model-b', 'model-c']],
    ['two names share one ban', 'model-b and model-c should not be used.', ['model-b', 'model-c']],
    ['a list shares one ban', 'model-a, model-b and model-c are forbidden.', ['model-a', 'model-b', 'model-c']],
    ['any model except one', 'Any model except model-b.', ['model-b']],
    ['use A, not B keeps A', 'Use model-a, not model-b.', ['model-b']],
    [
      'by clause, not by line: one long line bans only its own clause',
      'Everyday model-a, chores model-c; never model-b.',
      ['model-b'],
    ],
  ])('%s', (_what, prompt, expected) => {
    expect(readMore(prompt).toSorted()).toEqual([...expected].toSorted());
  });

  // Round 2 (ximena's tables, lizzette's and sky's sentences): the ban is read by clause; what is wanted stays wanted.
  test.each([
    ['ever after the negation', 'Don’t ever use model-b.', ['model-b']],
    ['a comma and ever', 'Never, ever use model-b.', ['model-b']],
    ['no helper may', 'No helper may use model-b.', ['model-b']],
    ['the use of', 'Avoid the use of model-b.', ['model-b']],
    ['take is part of the ban', 'Never take model-b.', ['model-b']],
    ['try is part of the ban', 'Never try model-b.', ['model-b']],
    ['can’t', 'You can’t use model-b.', ['model-b']],
    ['cannot', 'You cannot use model-b.', ['model-b']],
    ['shouldn’t', 'You shouldn’t use model-b.', ['model-b']],
    ['mustn’t', 'You mustn’t use model-b.', ['model-b']],
    ['isn’t allowed', 'model-b isn’t allowed.', ['model-b']],
    ['shouldn’t be used, with a friend', 'model-b and model-c shouldn’t be used.', ['model-b', 'model-c']],
    ['a quota word behind never', 'Never use model-b because of its rate limit.', ['model-b']],
    ['a quota word in a bracket', 'Avoid model-b (rate limits).', ['model-b']],
    ['a quota word after a comma', 'Don’t use model-b, model-c at the limit.', ['model-b', 'model-c']],
    ['high-cost is not an effort', 'Never high-cost models: model-b.', ['model-b']],
    ['high-cost models such as', 'Never high-cost models such as model-b.', ['model-b']],
    ['low quality ones like', 'Not low quality ones like model-b.', ['model-b']],
    ['e.g. does not end the clause', 'Never the expensive ones, e.g. model-b.', ['model-b']],
    ['a line break after use', 'Never use\nmodel-b', ['model-b']],
    ['a list on the lines below a colon', 'Never:\nmodel-b\nmodel-c\n', ['model-b', 'model-c']],
    ['the ban comes after a reason', 'model-b is too expensive, don’t use it.', ['model-b']],
    ['the ban after a colon', 'model-b for chores: never.', ['model-b']],
    ['it points back into the clause before', 'model-b is expensive. Never use it.', ['model-b']],
    ['a family as a bare word', 'Chores: nova-astra-1. Never Astra.', ['nova-astra-1']],
    [
      'two families',
      'Chores: nova-astra-1, nova-astra-2. Never Astra or Nova models.',
      ['nova-astra-1', 'nova-astra-2'],
    ],
    // What is wanted stays wanted.
    ['a condition is not a ban on the name in it', 'If model-a is not ready, use big-model.', []],
    [
      'a plain list without full stops bans only its own line',
      '- Everyday: model-a\n- Never: model-b\n- Chores: model-c',
      ['model-b'],
    ],
    ['an effort between a name and its friend', 'model-a, never max, then model-b.', []],
    ['not available is a condition', 'If model-a is not available, model-b.', []],
    [
      'a ban never reaches back over a clause that names a model',
      'Planning: big-model. Everyday: model-a. model-b is too expensive, don’t use it.',
      ['model-b'],
    ],
    ['not use model-b, limits are tight', 'Do not use model-b, limits are tight.', ['model-b']],
    ['not use model-b when free', 'Do not use model-b when free.', ['model-b']],
    ['a dashed family word', 'Chores: nova-astra-1. Never Nova-Astra.', ['nova-astra-1']],
    ['a model without quota', 'Without model-a quota, model-b.', []],
  ])('%s', (_what, prompt, expected) => {
    expect(readMore(prompt).toSorted()).toEqual([...expected].toSorted());
  });

  test('a ban that matches no model here is told, and so is a family that matches nothing', () => {
    const bans = promptBans(
      'Chores: model-a. Never old-y-9 and Zeta models. Never any Astra model.',
      modelVocabulary(FLEET),
    );
    expect(bans.unknown).toEqual(['old-y-9']);
    expect(bans.families.toSorted()).toEqual(['astra', 'zeta']);
    expect(bans.models).toEqual([]);
  });
  test('a ban on a name no model here has is told, whether it comes before or after the ban', () => {
    const vocabulary = modelVocabulary(FLEET);
    expect(promptBans('Chores: model-a. old-y-9 (never).', vocabulary).unknown).toEqual(['old-y-9']);
    expect(promptBans('Chores: model-a. old-y-9 is forbidden.', vocabulary).unknown).toEqual(['old-y-9']);
    expect(promptBans('Chores: model-a. Never old-y-9.', vocabulary).unknown).toEqual(['old-y-9']);
    expect(promptBans('Chores: model-a, old-y-9.', vocabulary).unknown).toEqual([]);
  });

  describe('a long or odd prompt is read in one quick pass', () => {
    const vocabulary = modelVocabulary(FLEET);
    const quick = (prompt: string): void => {
      expect(promptBans(prompt, vocabulary)).toBeDefined();
    };
    test.each([
      ['never ', 'never '.repeat(MAX_ROUTING_PROMPT_CHARS / 6)],
      ['never X or ', 'never model-a or '.repeat(MAX_ROUTING_PROMPT_CHARS / 17)],
      ['X, ', 'model-a, '.repeat(MAX_ROUTING_PROMPT_CHARS / 9)],
      ['not and line breaks', 'not\n'.repeat(MAX_ROUTING_PROMPT_CHARS / 5)],
      ['one word', 'a'.repeat(MAX_ROUTING_PROMPT_CHARS)],
    ])('the longest prompt of %s', (_what, prompt) => quick(prompt));

    test('only the first characters up to the limit are read, and it is said', () => {
      expect(
        promptBans(`Chores: model-a. ${' '.repeat(MAX_ROUTING_PROMPT_CHARS + 100)}Never model-b.`, vocabulary).cut,
      ).toBe(true);
      expect(promptBans('Chores: model-a. Never model-b.', vocabulary).cut).toBe(false);
    });

    test('an invisible character inside a word changes nothing', () => {
      const plain = promptBans('Chores: model-a. Never model-b.', vocabulary).models.map(model => model.id);
      for (const mark of ['\u200B', '\u200C', '\u200D', '\u2060', '\uFEFF', '\u00AD'])
        expect(promptBans(`Chores: model-a. Ne${mark}ver model-b.`, vocabulary).models.map(model => model.id)).toEqual(
          plain,
        );
    });
  });

  test('a long prompt written the way people write: only the Astra family and the mini are banned, "max" is an effort', () => {
    const fleet = [
      model('nova-6', 'Nova 6'),
      model('nova-5', 'Nova 5'),
      model('nova-6-mini', 'Nova 6 Mini'),
      model('opal-5', 'Opal 5'),
      model('nova-astra-1', 'Nova Astra 1'),
    ];
    const prompt =
      'On Codex: nova-6 for review, nova-5 for the rest, always at high, fast mode off; never any Astra model (cost) or nova-6-mini. Planning: opal-5 only, never max: medium for plans, high for design. Refused: try another login.';
    const named = namedModels(prompt, modelVocabulary(fleet));
    expect(named.filter(entry => entry.forbidden !== true).map(entry => entry.model.id)).toEqual([
      'nova-6',
      'nova-5',
      'opal-5',
    ]);
    expect(named.filter(entry => entry.forbidden === true).map(entry => entry.model.id)).toEqual(['nova-6-mini']);
  });
});

describe('a condition Auto cannot meet by itself ties a model to the owner’s yes', () => {
  const vocabulary = modelVocabulary(FLEET);
  const run = (prompt: string) => {
    const named = namedModels(prompt, vocabulary);
    const bans = promptBans(prompt, vocabulary);
    return {
      allowed: named.filter(entry => entry.forbidden !== true).map(entry => entry.model.id),
      askFirst: bans.askFirst.map(entry => entry.id),
      families: bans.askFirstFamilies,
      never: bans.models.map(entry => entry.id),
    };
  };

  test.each([
    ['only with my yes, after the model', 'Chores: model-a. model-b only with my yes.', ['model-a'], ['model-b']],
    ['ask me first, after the model', 'Chores: model-a. model-b: ask me first.', ['model-a'], ['model-b']],
    ['only if I say so', 'Chores: model-a; model-b only if I say so.', ['model-a'], ['model-b']],
    ['only when I ask', 'Chores: model-a. model-c only when I ask for it.', ['model-a'], ['model-c']],
    ['before the model', 'model-a first; ask me first before model-b.', ['model-a'], ['model-b']],
    [
      'two names joined',
      'Chores: model-a. Ask me first before model-b or model-c.',
      ['model-a'],
      ['model-b', 'model-c'],
    ],
    ['a long ask by name', 'Use model-a. Ask me first before gpt-6.2-sol.', ['model-a'], ['gpt-6.2-sol']],
  ])('%s', (_what, prompt, allowed, askFirst) => {
    expect(run(prompt)).toEqual({ allowed, askFirst, families: [], never: [] });
  });

  test('"Ask me anything. Use model-a" is no condition and bans nothing', () => {
    expect(run('Ask me anything. Use model-a.')).toEqual({
      allowed: ['model-a'],
      askFirst: [],
      families: [],
      never: [],
    });
  });

  test.each([
    ['its own sentence, after the model', 'Use model-a. model-b: hard work. Ask me first.', ['model-a'], ['model-b']],
    ['its own sentence, "only with my yes"', 'Use model-a, model-b. Only with my yes.', [], ['model-a', 'model-b']],
    ['"needs my approval"', 'Chores: model-a. model-b needs my approval.', ['model-a'], ['model-b']],
    ['"only on my request"', 'Chores: model-a. model-c only on my request.', ['model-a'], ['model-c']],
    ['"with my approval"', 'Chores: model-a. model-c with my approval.', ['model-a'], ['model-c']],
    [
      'ahead, with a comma, the NEXT name is the one',
      'Use model-a, ask me first before model-b.',
      ['model-a'],
      ['model-b'],
    ],
    ['ahead with "and"', 'Use model-a and ask me first before model-b.', ['model-a'], ['model-b']],
    ['ahead in brackets', 'Everyday model-a (ask me first before model-b).', ['model-a'], ['model-b']],
    ['the words lead straight to the name', 'Everyday model-a, only with my yes model-b.', ['model-a'], ['model-b']],
    ['"only" first, the name between: with my yes', 'Only use model-b with my yes.', [], ['model-b']],
    ['"only" first, the name between: with my OK', 'Only use model-b with my OK.', [], ['model-b']],
    ['"only" first, the name between: if I say so', 'Only use model-b if I say so.', [], ['model-b']],
    ['"only" first, the name between: when I ask', 'Only use model-b when I ask.', [], ['model-b']],
    ['"only" with "asked"', 'Use model-b only when asked.', [], ['model-b']],
    ['"only" with "request"', 'Use model-b only on request.', [], ['model-b']],
    ['"with my yes" with no "only"', 'Use model-b with my yes.', [], ['model-b']],
    ['"ask first" with no "me"', 'model-b: ask first.', [], ['model-b']],
    [
      'the held sentence leaves the others alone',
      'Only use model-b with my yes. Chores: model-a.',
      ['model-a'],
      ['model-b'],
    ],
    ['"only" with no word about the owner holds nothing', 'Planning: model-a only, never at max.', ['model-a'], []],
    [
      'two after the words',
      'Use model-a for all, and only after my OK model-b or model-c.',
      ['model-a'],
      ['model-b', 'model-c'],
    ],
  ])('the words and the name they are about: %s', (_what, prompt, allowed, askFirst) => {
    const result = run(prompt);
    expect(result.allowed.toSorted()).toEqual([...allowed].toSorted());
    expect(result.askFirst.toSorted()).toEqual([...askFirst].toSorted());
    expect(result.never).toEqual([]);
  });

  test.each([
    [
      '"Never without my yes" in its own sentence',
      'model-b is for hard work. Never without my yes. Use model-a.',
      ['model-a'],
      ['model-b'],
    ],
    [
      '"not without my approval"',
      'model-b: hard work. Not without my approval. Use model-a.',
      ['model-a'],
      ['model-b'],
    ],
    ['"never without asking me"', 'Chores: model-b. Never without asking me. Use model-a.', ['model-a'], ['model-b']],
    ['"ask me before you use X"', 'Ask me before you use model-b. Use model-a.', ['model-a'], ['model-b']],
    ['"ask me first before you use X"', 'Ask me first before you use model-b. Use model-a.', ['model-a'], ['model-b']],
    ['"ask me before you start X"', 'Ask me before you start model-b, then use model-a.', ['model-a'], ['model-b']],
    ['"ask me before using X"', 'Ask me before using model-b. Use model-a.', ['model-a'], ['model-b']],
    ['"ask me before we take X"', 'Ask me before we take model-b. Use model-a.', ['model-a'], ['model-b']],
    [
      'a name before: "ask me first before you use X"',
      'Everyday model-a. Ask me first before you use model-b.',
      ['model-a'],
      ['model-b'],
    ],
    [
      'a list after: "ask me before you use X or Y"',
      'Everyday model-a. Ask me before you use model-b or model-c.',
      ['model-a'],
      ['model-b', 'model-c'],
    ],
    [
      '"check with me before you take X"',
      'Everyday model-a. Check with me before you take model-b.',
      ['model-a'],
      ['model-b'],
    ],
    [
      'a bare use right after the words, no comma: both are held',
      'model-b only with my yes use model-a instead.',
      [],
      ['model-a', 'model-b'],
    ],
    [
      'the default first, then a bare use: both are held',
      'model-a is the default, only with my yes use model-b.',
      [],
      ['model-a', 'model-b'],
    ],
    [
      'a comma after the words makes the use a new permission',
      'model-b only with my yes, use model-a instead.',
      ['model-a'],
      ['model-b'],
    ],
    [
      'a full stop after the words makes the use a new permission',
      'model-b only with my yes. Use model-a instead.',
      ['model-a'],
      ['model-b'],
    ],
    ['"Before X, ask me" with no verb', 'Before model-b, ask me. Use model-a.', ['model-a'], ['model-b']],
    ['ahead with a bare use stays a lead', 'Everyday model-a, ask me before use model-b.', ['model-a'], ['model-b']],
    [
      'the turned order: "Before you use X, ask me"',
      'Before you use model-b, ask me. Use model-a.',
      ['model-a'],
      ['model-b'],
    ],
    [
      'the turned order with two names and "check with me"',
      'Before using model-b or model-c, check with me. Use model-a.',
      ['model-a'],
      ['model-b', 'model-c'],
    ],
    [
      'the turned order with "I want to say yes"',
      'Before you start model-b I want to say yes. Use model-a.',
      ['model-a'],
      ['model-b'],
    ],
    [
      '"Before lunch use X, ask me if stuck" ties nothing',
      'Before lunch use model-a, ask me if stuck.',
      ['model-a'],
      [],
    ],
    [
      '"ask me first if you want to use X"',
      'Everyday model-a. Ask me first if you want to use model-b.',
      ['model-a'],
      ['model-b'],
    ],
  ])('the words with leading words between: %s', (_what, prompt, allowed, askFirst) => {
    const result = run(prompt);
    expect(result.allowed.toSorted()).toEqual([...allowed].toSorted());
    expect(result.askFirst.toSorted()).toEqual([...askFirst].toSorted());
    expect(promptBans(prompt, vocabulary).loose).toEqual([]);
  });

  test('words that tie to no model at all are told, and not guessed', () => {
    expect(promptBans('Ask me first.', vocabulary).loose).toEqual(['ask me first']);
    expect(promptBans('Chores: model-a. Ask me first.', vocabulary).loose).toEqual([]);
  });

  test.each([
    [
      'a family beside a named model, ahead',
      'Ask me first before model-b or any Astra model. Chores: nova-astra-1, model-a.',
      ['model-a'],
      ['model-b', 'nova-astra-1'],
      ['astra'],
    ],
    [
      'a family beside a named model, before the words',
      'model-b and Astra models only with my yes. Chores: nova-astra-1, model-a.',
      ['model-a'],
      ['model-b', 'nova-astra-1'],
      ['astra'],
    ],
    [
      'a family in a list with a name, then a way on',
      'Everyday model-a, Astra models only with my yes, then nova-astra-1.',
      [],
      ['model-a', 'nova-astra-1'],
      ['astra'],
    ],
    [
      'the maker as the family',
      'Any Acme model only with my yes. Planning: model-a, gpt-6.2-sol.',
      [],
      ['model-a', 'gpt-6.2-sol'],
      ['acme'],
    ],
  ])('%s', (_what, prompt, allowed, askFirst, families) => {
    const result = run(prompt);
    expect(result.allowed.toSorted()).toEqual([...allowed].toSorted());
    expect(result.askFirst.toSorted()).toEqual([...askFirst].toSorted());
    expect(result.families).toEqual(families);
  });

  test('a family: before the words, or after them, with no model named in the clause', () => {
    expect(run('Chores: nova-astra-1, model-a. Astra models only with my yes.')).toEqual({
      allowed: ['model-a'],
      askFirst: ['nova-astra-1'],
      families: ['astra'],
      never: [],
    });
    expect(run('Chores: nova-astra-2, model-a. Ask me first before any Astra model.')).toEqual({
      allowed: ['model-a'],
      askFirst: ['nova-astra-2'],
      families: ['astra'],
      never: [],
    });
  });

  test('a name no model here has is told as not understood, and bans nothing else', () => {
    expect(promptBans('Chores: model-a. old-y-9 only with my yes.', vocabulary).unknown).toEqual(['old-y-9']);
  });

  test('a never and a yes on the same model: it is in both lists, Auto never takes it', () => {
    const prompt = 'Chores: model-a. Never model-b. model-b: ask me first.';
    expect(run(prompt).allowed).toEqual(['model-a']);
  });
});

describe('a dashed word that is no family word names only the models that carry ALL its parts', () => {
  // The parts are looked up in the words of ONE model: they are never spread over several models of a maker.
  const fleet = [
    model('nova-6.2-sol', 'Nova 6.2 Sol'),
    model('nova-6', 'Nova 6'),
    model('nova-astra-1', 'Nova Astra 1'),
    model('opal-5-pro', 'Opal 5 Pro'),
  ];
  const vocabulary = modelVocabulary(fleet);
  const run = (prompt: string) => {
    const named = namedModels(prompt, vocabulary);
    const bans = promptBans(prompt, vocabulary);
    return {
      allowed: named.filter(entry => entry.forbidden !== true).map(entry => entry.model.id),
      forbidden: named.filter(entry => entry.forbidden === true).map(entry => entry.model.id),
      unknown: bans.unknown,
    };
  };

  test.each([
    [
      'a banned name this machine does not have bans nothing else',
      'Review: nova-6.2-sol. Never nova-9-old.',
      { allowed: ['nova-6.2-sol'], forbidden: [], unknown: ['nova-9-old'] },
    ],
    [
      'a banned half-name of a model that is here is told too, and the whole family stays',
      'Review: nova-6.2-sol, then nova-6; never any Astra model or nova-6-tiny.',
      { allowed: ['nova-6.2-sol', 'nova-6'], forbidden: [], unknown: ['nova-6-tiny'] },
    ],
    [
      'an old name of a maker the prompt otherwise wants takes nothing out',
      'No opal-3-mini. Planning: opal-5-pro.',
      { allowed: ['opal-5-pro'], forbidden: [], unknown: ['opal-3-mini'] },
    ],
    [
      'Nova-Astra is nova-astra-1 only, and nova-6 stays',
      'Never Nova-Astra. Review: nova-6, nova-astra-1.',
      { allowed: ['nova-6'], forbidden: ['nova-astra-1'], unknown: [] },
    ],
  ])('%s', (_what, prompt, expected) => {
    expect(run(prompt)).toEqual(expected);
  });

  test('a prompt of ordinary dashed words says nothing about models', () => {
    expect(run('Review: nova-6. Never a well-known tool, never a half-baked plan.')).toEqual({
      allowed: ['nova-6'],
      forbidden: [],
      unknown: [],
    });
  });

  test.each([
    ['Never nova-6.3-sol. Review: nova-6.2-sol, nova-6.', ['nova-6.2-sol', 'nova-6'], ['nova-6.3-sol']],
    ['Never nova-6.1-old; nova-6.2-sol for review.', ['nova-6.2-sol'], ['nova-6.1-old']],
    ['Never opal-5.1. Planning: opal-5-pro.', ['opal-5-pro'], ['opal-5.1']],
  ])('a name with a dot is compared whole: %s', (prompt, allowed, unknown) => {
    expect(run(prompt)).toEqual({ allowed, forbidden: [], unknown });
  });

  test('the family a dashed word names is shown as written', () => {
    expect(promptBans('Never Nova-Astra. Review: nova-6.', vocabulary).families).toEqual(['nova-astra']);
  });
});
