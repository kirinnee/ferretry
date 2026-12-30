import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import { FerretBoxSchema } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';

/** `GET /v1/ferrets/:ferretId/box`: the text a waiting message stands behind, read from the terminal and nothing else. */

const FERRET = 'mvuc7tsf-0c3d50df';
const prompt = { alive: true, dead: false, promptReady: false, activeWork: false };

const read = async (seen: unknown, ferret = FERRET) => {
  const host = await testHost({
    plugins: [daemon],
    fakes: {
      mailbox: new FakeMailbox(),
      ferrets: {
        get: async (id: string) => (id === FERRET ? { id, state: 'idle', mode: 'interactive' } : undefined),
        list: async () => [],
        resolve: async () => ({ kind: 'unknown' as const }),
        harness: async () => (seen === undefined ? undefined : { observe: async () => seen }),
      },
      asks: new StubAsksV2(),
    },
    clock: fixedClock('2026-12-29T09:00:00Z'),
  });
  return await host.request('GET', `/v1/ferrets/${ferret}/box`, { as: owner() });
};
const textOf = async (seen: unknown) => FerretBoxSchema.parse(await (await read(seen)).json()).text;

describe('the text in a ferret’s own message box', () => {
  test('is given exactly as it stands: sending or clearing it must name it so', async () => {
    const draft = '(voice) please  check\nthe build';
    expect(await textOf({ ok: true, value: { ...prompt, draft } })).toBe(draft);
  });

  test.each([
    ['an empty box', { ok: true, value: { ...prompt, promptReady: true } }],
    ['only spaces', { ok: true, value: { ...prompt, draft: '  \n' } }],
    [
      'a dialog in front of it',
      { ok: true, value: { ...prompt, draft: 'words', blockingPrompt: 'Trust this folder?' } },
    ],
    ['a start that still holds the words', { ok: true, value: { ...prompt, draft: 'words', startupParked: true } }],
    ['a program that is gone', { ok: true, value: { ...prompt, draft: 'words', dead: true } }],
    ['more than can be named in a press', { ok: true, value: { ...prompt, draft: 'x'.repeat(20_001) } }],
    ['a terminal that cannot be read', { ok: false, error: { refused: 'no_pane' } }],
    ['a ferret with no terminal', undefined],
  ])('is nothing for %s', async (_what, seen) => {
    expect(await textOf(seen)).toBeUndefined();
  });

  test('of a ferret nobody knows is a 404', async () => {
    expect((await read({ ok: true, value: prompt }, 'mvuc7tsg-11111111')).status).toBe(404);
  });
});
