/** What a start would run on, read and not started: the facts a card shows before the owner's yes (docs/pack-mode.md). */
import { expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import type { RuntimeStartResolution, StartChoice, StartRequest } from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner, fenced, ferretId, T0 } from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { startDefaultModel } from '../../../../daemon/lib/ferrets/model-refusal.ts';
import { cardHolds } from '../../../../daemon/lib/ferrets/top-level-start.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

const NAMED = { folder: '/work', by: 'owner', runtime: 'ra' } as unknown as StartRequest;
const AUTO = { folder: '/work', by: 'owner', options: { auto: true } } as StartRequest;

function rig(more: object = {}) {
  const full = new Set<string>();
  const asks = { first: true };
  const registry = new FerretRegistry([]);
  const runner = new FakeRunner();
  const chosen: unknown[] = [];
  const service = new FerretsService(registry, new FerretTokenDirectory(), {
    now: () => T0,
    newId: () => ferretId('f1'),
    newName: () => 'fern',
    harness: () => Object.assign(new FakeHarness(), { asksFirst: () => asks.first }),
    harnessKeys: () => ['claude-code'],
    runner: () => runner,
    folder: (path: string) => (path === '/gone' ? err('no such folder') : ok(fenced(path))),
    asks: NO_ASKS,
    runtimeStart: async (runtime: string): Promise<RuntimeStartResolution> =>
      full.has(runtime)
        ? { ok: false, sentence: `runtime ${runtime} is out of quota` }
        : { ok: true, harness: 'claude-code', login: runtime === 'ra' ? 'la' : 'lb', model: 'opus' },
    chooseStart: async (input: unknown): Promise<StartChoice> => {
      chosen.push(input);
      const runtime = ['ra', 'rb'].find(each => !full.has(each));
      return runtime === undefined
        ? { ok: false, sentence: 'no login has room' }
        : { ok: true, runtime, model: 'opus', effort: 'high', why: 'x' };
    },
    ...more,
  } as unknown as FerretsPorts);
  const settled = async (request: StartRequest) => {
    const answer = await service.settleStart(request);
    if (!answer.ok) throw new Error(answer.error.reason);
    return answer.value;
  };
  return { service, settled, full, asks, registry, runner, chosen };
}

test('a named runtime stays as it was asked, with its login, model and rights, and nothing starts', async () => {
  const w = rig();
  const answer = await w.settled(NAMED);
  expect(answer).toMatchObject({ runtime: 'ra', login: 'la', model: 'opus', asksFirst: true, open: false });
  expect(answer.request).toBe(NAMED);
  expect(w.runner.starts).toBe(0);
});

test('where Ferretry chooses, the model is held and the login is open: a press while the first is full takes another one', async () => {
  const w = rig();
  const card = await w.settled(AUTO);
  expect(card).toMatchObject({ login: 'la', open: true });
  expect(card.request.options).toEqual({ auto: true, model: 'opus', effort: 'high' });
  w.full.add('ra');
  const now = await w.settled(card.request);
  expect(now.login).toBe('lb');
  expect(w.chosen.at(-1)).toMatchObject({ model: 'opus', harness: 'claude-code' });
  expect(cardHolds(card, now)).toBe(true);
});

test('the card names the model also where nobody named one: the one the runtime starts on', async () => {
  const choices = [
    { value: 'haiku', label: 'Haiku', reasoningEfforts: [] },
    { value: 'sonnet', label: 'Sonnet', isDefault: true as const, reasoningEfforts: [] },
  ];
  const read = async (runtime: string) => {
    if (runtime === 'rb') throw new Error('away');
    return { harness: 'claude-code' as const, source: 'wrapper-inventory' as const, choices };
  };
  const w = rig({
    defaultModel: startDefaultModel(read, async answer => await answer),
    runtimeStart: async () => ({ ok: true, harness: 'claude-code', login: 'la' }),
  });
  expect((await w.settled(NAMED)).model).toBe('sonnet');
  expect((await w.settled({ ...NAMED, options: { model: 'opus' } })).model).toBe('opus');
  expect((await w.settled({ ...NAMED, runtime: 'rb' })).model).toBeUndefined();
});

test('a card of a named runtime is not true any more with another login or model, nor any card with other rights', async () => {
  const w = rig();
  const card = await w.settled(NAMED);
  expect(cardHolds(card, await w.settled(NAMED))).toBe(true);
  expect(cardHolds(card, { ...card, login: 'lb' })).toBe(false);
  expect(cardHolds(card, { ...card, model: 'sonnet' })).toBe(false);
  const { model: _model, ...unnamed } = card;
  expect(cardHolds(unnamed, card)).toBe(true);
  expect(cardHolds(card, unnamed)).toBe(false);
  w.asks.first = false;
  expect(cardHolds(card, await w.settled(NAMED))).toBe(false);
});

test('says why it can not: a folder that is gone, a login without room, a model that is not served, nobody with room', async () => {
  const w = rig({
    modelRefusal: async (_runtime: string, model?: string) => (model === 'tiny' ? 'not served' : undefined),
  });
  const no = async (request: StartRequest) => {
    const answer = await w.service.settleStart(request);
    return answer.ok ? '' : answer.error.reason;
  };
  expect(await no({ ...NAMED, folder: '/gone' })).toContain('no such folder');
  expect(await no({ ...NAMED, options: { model: 'tiny' } })).toBe('not served');
  w.full.add('ra').add('rb');
  expect(await no(NAMED)).toContain('out of quota');
  expect(await no(AUTO)).toContain('no login has room');
});
