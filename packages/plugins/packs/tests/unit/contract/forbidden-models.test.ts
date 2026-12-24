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
});
