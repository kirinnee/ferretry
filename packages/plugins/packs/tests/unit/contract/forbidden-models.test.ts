import { describe, expect, test } from 'bun:test';
import { modelVocabulary, namedModels, type PackFleetModel } from '../../../contract/index.ts';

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
