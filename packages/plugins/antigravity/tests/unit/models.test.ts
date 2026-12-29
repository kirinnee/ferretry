import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { antigravityModels, modelChoice, modelSlug } from '../../daemon/lib/models.ts';

/** The slugs `agy models` prints in the docs: the Gemini rows, one per effort. */
async function documentedSlugs(): Promise<readonly string[]> {
  const text = await readFile(new URL('../fixtures/agy-models.txt', import.meta.url), 'utf8');
  return text
    .split('\n')
    .map(line => line.split(/\s+/u)[0] ?? '')
    .filter(slug => slug !== '');
}

describe('Antigravity models', () => {
  test('every slug the CLI documents is reachable from a choice and an effort, and nothing else is offered', async () => {
    const documented = await documentedSlugs();
    const offered = antigravityModels().choices.flatMap(choice =>
      choice.variants === undefined ? [choice.id] : choice.variants.map(effort => modelSlug(choice.id, effort)),
    );
    expect([...offered].sort()).toEqual([...documented].sort());
  });
  test("no default is pinned: Google names none, so a start with no model starts on the tool's own", () => {
    const models = antigravityModels();
    expect(models.default).toBeUndefined();
    expect(models.ownDefault).toBe(true);
    expect(models.choices.length).toBeGreaterThan(0);
  });
  test('an effort the model does not offer falls back to medium, then the first; a full slug passes through', () => {
    expect(modelSlug('gemini-4-neon', 'xhigh')).toBe('gemini-4-neon-xhigh');
    expect(modelSlug('gemini-4-argon', 'xhigh')).toBe('gemini-4-argon-medium');
    expect(modelSlug('gemini-3.1-pro', undefined)).toBe('gemini-3.1-pro-high');
    expect(modelSlug('gemini-pro-orchestrator', 'high')).toBe('gemini-pro-orchestrator');
    expect(modelSlug('gemini-3.8-flash-high', undefined)).toBe('gemini-3.8-flash-high');
  });
});

describe('Antigravity ACP model choice', () => {
  test('a choice and an effort become agy’s own `model` and `thought_level` options', () => {
    expect(modelChoice('gemini-4-neon', 'xhigh')).toEqual({ model: 'gemini-4-neon', thought_level: 'xhigh' });
    expect(modelChoice('gemini-4-argon', 'xhigh')).toEqual({ model: 'gemini-4-argon', thought_level: 'medium' });
    expect(modelChoice('gemini-3.1-pro', undefined)).toEqual({ model: 'gemini-3.1-pro', thought_level: 'high' });
  });
  test('a model with no efforts, or one the table does not know, sets no thought level', () => {
    expect(modelChoice('gemini-pro-orchestrator', 'high')).toEqual({ model: 'gemini-pro-orchestrator' });
    expect(modelChoice('some-new-model', 'high')).toEqual({ model: 'some-new-model' });
  });
  test('a full slug a person typed is split into its model and effort', () => {
    expect(modelChoice('gemini-3.8-flash-high', undefined)).toEqual({
      model: 'gemini-3.8-flash',
      thought_level: 'high',
    });
  });
});
