import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { antigravityModels, modelSlug } from '../../daemon/lib/models.ts';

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
  test('the default names a choice', () => {
    const models = antigravityModels();
    expect(models.choices.map(choice => choice.id)).toContain(models.default ?? '');
  });
  test('an effort the model does not offer falls back to medium, then the first; a full slug passes through', () => {
    expect(modelSlug('gemini-4-neon', 'xhigh')).toBe('gemini-4-neon-xhigh');
    expect(modelSlug('gemini-4-argon', 'xhigh')).toBe('gemini-4-argon-medium');
    expect(modelSlug('gemini-3.1-pro', undefined)).toBe('gemini-3.1-pro-high');
    expect(modelSlug('gemini-pro-orchestrator', 'high')).toBe('gemini-pro-orchestrator');
    expect(modelSlug('gemini-3.8-flash-high', undefined)).toBe('gemini-3.8-flash-high');
  });
});
