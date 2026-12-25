import { describe, expect, test } from 'bun:test';
import { additivesFixture } from './additives-fixture.ts';

/**
 * `FerretsApi.failedTurn`: a tail read on THIS call, never inside `prompt` (which pages ask every few seconds). It proves nothing
 * unless the bound reader does.
 */
describe('FerretsApi.failedTurn: what the newest turn failed on, or nothing', () => {
  test('answers what the bound reader proved', async () => {
    const f = additivesFixture({ failedTurnState: async () => ({ kind: 'login-ended', at: 1_000 }) });
    expect(await f.service.failedTurn(f.id)).toEqual({ kind: 'login-ended', at: 1_000 });
  });

  test('answers nothing when the reader proves nothing, throws, or is not bound', async () => {
    const none = additivesFixture({ failedTurnState: async () => undefined });
    const broken = additivesFixture({
      failedTurnState: async () => {
        throw new Error('the tail is locked');
      },
    });
    expect(await none.service.failedTurn(none.id)).toBeUndefined();
    expect(await broken.service.failedTurn(broken.id)).toBeUndefined();
    expect(await additivesFixture().service.failedTurn(additivesFixture().id)).toBeUndefined();
  });

  test('answers undefined for a ferret this daemon does not know', async () => {
    const f = additivesFixture({ empty: true, failedTurnState: async () => ({ kind: 'limit', at: 1 }) });
    expect(await f.service.failedTurn(f.id)).toBeUndefined();
  });

  test('is never part of what prompt() answers', async () => {
    const f = additivesFixture({ promptState: async () => ({}), failedTurnState: async () => ({ kind: 'limit', at: 1 }) });
    expect(await f.service.prompt(f.id)).toEqual({});
  });
});
