import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { antigravityModels, modelChoice } from '../../daemon/lib/models.ts';

/** The slugs `agy models` prints (the docs' Gemini rows, and the Claude rows `agy acp` offers): one per effort. */
async function documentedSlugs(): Promise<readonly string[]> {
  const text = await readFile(new URL('../fixtures/agy-models.txt', import.meta.url), 'utf8');
  return text
    .split('\n')
    .map(line => line.split(/\s+/u)[0] ?? '')
    .filter(slug => slug !== '');
}

/** What `session/new` offers as separate `model` and `thought_level` options is a slug again when joined. */
const joined = (model: string, effort: string | undefined): string => {
  const choice = modelChoice(model, effort);
  return choice.thought_level === undefined ? choice.model : `${choice.model}-${choice.thought_level}`;
};

describe('Antigravity models', () => {
  test('every slug the CLI documents is reachable from a choice and an effort, and nothing else is offered', async () => {
    const documented = await documentedSlugs();
    const offered = antigravityModels().choices.flatMap(choice =>
      choice.variants === undefined ? [choice.id] : choice.variants.map(effort => joined(choice.id, effort)),
    );
    expect([...offered].sort()).toEqual([...documented].sort());
  });
  test('the default names a choice', () => {
    const models = antigravityModels();
    expect(models.choices.map(choice => choice.id)).toContain(models.default ?? '');
  });
  test('a choice and an effort become agy’s own `model` and `thought_level` options', () => {
    expect(modelChoice('gemini-4-neon', 'xhigh')).toEqual({ model: 'gemini-4-neon', thought_level: 'xhigh' });
    expect(modelChoice('claude-sonnet-5-5', 'low')).toEqual({ model: 'claude-sonnet-5-5', thought_level: 'low' });
  });
  test('an effort the model does not offer falls back to medium, then the first; a model with none sets none', () => {
    expect(modelChoice('gemini-4-argon', 'xhigh')).toEqual({ model: 'gemini-4-argon', thought_level: 'medium' });
    expect(modelChoice('gemini-3.1-pro', undefined)).toEqual({ model: 'gemini-3.1-pro', thought_level: 'high' });
    expect(modelChoice('gemini-pro-orchestrator', 'high')).toEqual({ model: 'gemini-pro-orchestrator' });
  });
  test('a full slug a person typed is split; an unknown name passes through as the model', () => {
    expect(modelChoice('gemini-3.8-flash-high', undefined)).toEqual({
      model: 'gemini-3.8-flash',
      thought_level: 'high',
    });
    expect(modelChoice('gemini-3.8-flash-high', 'medium')).toEqual({
      model: 'gemini-3.8-flash',
      thought_level: 'medium',
    });
    expect(modelChoice('some-new-model', 'high')).toEqual({ model: 'some-new-model' });
  });
});
