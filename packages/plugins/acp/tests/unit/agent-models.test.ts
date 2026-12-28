import { describe, expect, test } from 'bun:test';
import { agentModelsOf, confirmedOf, withCurrent } from '../../daemon/lib/agent-models.ts';
import { MAX_AGENT_MODELS, MAX_AGENT_WORD } from '../../contract/index.ts';

/** What an agent says about its models and what it says is current: every word is cleaned and bounded, an absent word is absent. */

describe('the models an agent lists', () => {
  test('are its current model and each available one, named by its own words or by the id', () => {
    expect(
      agentModelsOf({
        models: { currentModelId: 'm1', availableModels: [{ modelId: 'm1', name: 'First' }, { modelId: 'm2' }] },
      }),
    ).toEqual({
      current: 'm1',
      available: [
        { id: 'm1', name: 'First' },
        { id: 'm2', name: 'm2' },
      ],
    });
  });

  test('say nothing when the answer holds none, or holds something that is not a list', () => {
    expect(agentModelsOf(undefined)).toBeUndefined();
    expect(agentModelsOf({})).toBeUndefined();
    expect(agentModelsOf({ models: 'm1' })).toBeUndefined();
    expect(agentModelsOf({ models: {} })).toBeUndefined();
  });

  test('keep a current model with no list, and drop entries that are not whole, doubled or past the bound', () => {
    expect(agentModelsOf({ models: { currentModelId: 'm1' } })).toEqual({ current: 'm1', available: [] });
    const many = Array.from({ length: MAX_AGENT_MODELS + 20 }, (_, index) => ({ modelId: `m${index}` }));
    const listed = agentModelsOf({
      models: { availableModels: [null, 'text', { name: 'no id' }, { modelId: 'a' }, { modelId: 'a' }, ...many] },
    });
    // The bound is on what the agent sent: the five that are not whole or are doubled use up five of the places.
    expect(listed?.available).toHaveLength(MAX_AGENT_MODELS - 4);
    expect(listed?.available[0]).toEqual({ id: 'a', name: 'a' });
    expect(listed?.current).toBeUndefined();
  });

  test('are cleaned: one line, no control characters, bounded', () => {
    const listed = agentModelsOf({
      models: { currentModelId: '  m\u0007 1\n', availableModels: [{ modelId: 'x'.repeat(MAX_AGENT_WORD + 50) }] },
    });
    expect(listed?.current).toBe('m 1');
    expect(listed?.available[0]?.id).toHaveLength(MAX_AGENT_WORD);
  });
});

describe('what the agent reports as current after an option was set', () => {
  const answer = {
    configOptions: [
      { id: 'model', currentValue: 'm2' },
      { id: 'thought_level', currentValue: 'high' },
      { id: 'other', currentValue: 'x' },
    ],
  };

  test('is only the options asked about, as the agent said them', () => {
    expect(confirmedOf(answer, ['model'])).toEqual({ model: 'm2' });
    expect(confirmedOf(answer, ['model', 'thought_level'])).toEqual({ model: 'm2', thought_level: 'high' });
  });

  test('is nothing for an answer that carries no options, or an option it does not name', () => {
    expect(confirmedOf(undefined, ['model'])).toEqual({});
    expect(confirmedOf({}, ['model'])).toEqual({});
    expect(confirmedOf({ configOptions: 'no' }, ['model'])).toEqual({});
    expect(confirmedOf({ configOptions: [null, { id: 3 }, { id: 'model' }] }, ['model'])).toEqual({});
  });
});

describe('the model list after a model change', () => {
  const models = { current: 'm1', available: [{ id: 'm1', name: 'm1' }] };

  test('names what the agent reported', () => {
    expect(withCurrent(models, 'm2')).toEqual({ current: 'm2', available: models.available });
  });

  test('names no current model when the agent took the change and said nothing, never the one it ran before', () => {
    expect(withCurrent(models, undefined)).toEqual({ available: models.available });
  });
});
