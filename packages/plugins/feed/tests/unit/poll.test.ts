import { describe, expect, test } from 'bun:test';
import { FEED_MAX_MODEL_IDS } from '../../contract/index.ts';
import { buildUnsigned, capTotal, FOLLOWED, getJson, openRouterIds } from '../../scripts/poll.ts';
import { checkContent } from '../../scripts/sign.ts';

const modelsDev = (extra: Record<string, string[]> = {}): Record<string, unknown> =>
  Object.fromEntries(
    Object.values(FOLLOWED).map(provider => [
      provider,
      { models: Object.fromEntries((extra[provider] ?? ['m-1', 'm-2']).map(id => [id, {}])) },
    ]),
  );

describe('the poller', () => {
  test('keys the feed by catalog id, sorted, unique and grammar-clean, and the signer accepts it', () => {
    const built = buildUnsigned(
      modelsDev({
        anthropic: ['claude-fable-5-2', 'claude-fable-5-2x', 'has space'],
        openrouter: ['openai/gpt-6.2-sol'],
      }),
      { data: [{ id: 'openai/gpt-6.2-sol' }, { id: 'zed/model:free' }, { nope: 1 }] },
    );
    if (!built.ok) throw new Error(built.error);
    expect(built.feed.models.anthropic).toEqual(['claude-fable-5-2', 'claude-fable-5-2x']);
    expect(built.feed.models.openrouter).toEqual(['openai/gpt-6.2-sol', 'zed/model:free']);
    expect(Object.keys(built.feed.models).toSorted()).toEqual(Object.keys(FOLLOWED).toSorted());
    expect(checkContent(built.feed).ok).toBe(true);
  });

  test('a source that lacks a followed provider, or yields none for one, fails the run', () => {
    const missing = modelsDev();
    delete missing.anthropic;
    expect(buildUnsigned(missing, { data: [] })).toMatchObject({ ok: false });
    expect(buildUnsigned(modelsDev({ openai: ['has space'] }), { data: [] })).toMatchObject({ ok: false });
    expect(buildUnsigned([], { data: [] })).toMatchObject({ ok: false });
    expect(buildUnsigned(modelsDev(), { nope: 1 })).toMatchObject({
      ok: false,
      error: expect.stringContaining('OpenRouter'),
    });
    expect(openRouterIds({ data: 'x' })).toBeUndefined();
  });

  test('the total is cut to the feed cap from the largest list, never dropping a small provider', () => {
    const ids = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}-${String(i).padStart(5, '0')}`);
    const cut = capTotal({ small: ids(10, 's'), big: ids(FEED_MAX_MODEL_IDS + 500, 'b') });
    expect(cut.small).toHaveLength(10);
    expect(Object.values(cut).flat()).toHaveLength(FEED_MAX_MODEL_IDS);
  });

  test('a download is capped and must be JSON from a 200', async () => {
    const answer = (body: string, status = 200) =>
      (async () => new Response(body, { status })) as unknown as typeof fetch;
    expect(await getJson('https://models.test/api.json', answer('{"a":1}'))).toEqual({ a: 1 });
    await expect(getJson('https://models.test/api.json', answer('x', 503))).rejects.toThrow('503');
    await expect(getJson('https://models.test/api.json', answer('not json'))).rejects.toThrow('did not answer JSON');
  });
});
