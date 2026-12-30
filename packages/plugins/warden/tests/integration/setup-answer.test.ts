import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { WARDEN_SETUP_ANSWER } from '../../contract/index.ts';
import { setupAnswerRoutes } from '../../daemon/adapters/setup-answer-routes.ts';
import { StateSetupAnswer } from '../../daemon/adapters/setup-answer-store.ts';
import { wardenState } from '../support/kernel.ts';

const T1 = '2026-12-29T10:00:00.000Z' as Instant;
const T2 = '2026-12-29T11:00:00.000Z' as Instant;

describe('the setup answer store, over the real state port', () => {
  test('nothing stored reads as none', async () => {
    expect(await new StateSetupAnswer(wardenState()).read()).toEqual({ answer: 'none' });
  });

  test('each answer round trips, and a later different answer replaces the record', async () => {
    const store = new StateSetupAnswer(wardenState());
    for (const answer of ['saved', 'skipped', 'declined'] as const) {
      expect(await store.write(answer, T1)).toEqual({ answer, at: T1 });
      expect(await store.read()).toEqual({ answer, at: T1 });
    }
    expect(await store.write('saved', T2)).toEqual({ answer: 'saved', at: T2 });
    expect(await store.read()).toEqual({ answer: 'saved', at: T2 });
  });

  test('the same answer twice changes nothing: the first instant stays', async () => {
    const state = wardenState();
    const store = new StateSetupAnswer(state);
    await store.write('declined', T1);
    const before = state.folder.raw(WARDEN_SETUP_ANSWER);
    expect(await store.write('declined', T2)).toEqual({ answer: 'declined', at: T1 });
    expect(state.folder.raw(WARDEN_SETUP_ANSWER)).toBe(before);
  });

  test('a damaged file reads as none, and the next answer repairs it', async () => {
    for (const rubbish of ['rubbish', '{"format":1,"answer":"maybe","at":"x"}']) {
      const state = wardenState();
      const store = new StateSetupAnswer(state);
      state.folder.plant(WARDEN_SETUP_ANSWER, rubbish);
      expect(await store.read()).toEqual({ answer: 'none' });
      expect(await store.write('skipped', T1)).toEqual({ answer: 'skipped', at: T1 });
      expect(await store.read()).toEqual({ answer: 'skipped', at: T1 });
    }
  });

  test('a fault that is not the file itself (io) is thrown, never read as an answer, and the file is not removed', async () => {
    const state = wardenState();
    let removed = 0;
    (state as { remove: unknown }).remove = async () => {
      removed += 1;
    };
    (state as { update: unknown }).update = async () => ({
      ok: false,
      error: { file: 'warden/setup-answer.json', reason: 'io', sentence: 'the folder cannot be written' },
    });
    await expect(new StateSetupAnswer(state).write('saved', T1)).rejects.toThrow('the folder cannot be written');
    expect(removed).toBe(0);
  });
});

const call = (credential: CallContext['credential'], body: unknown = {}, actor = 'admin-ui'): CallContext => ({
  credential,
  actor: actor as CallContext['actor'],
  params: new Map(),
  request: { text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) } as CallContext['request'],
});
const owner = { kind: 'authenticated', tokenClass: 'admin' } as const;
const ferret = {
  kind: 'authenticated',
  tokenClass: 'ferret',
  ferret: 'f-lead',
} as unknown as CallContext['credential'];
const connector = { kind: 'authenticated', tokenClass: 'connector' } as unknown as CallContext['credential'];

function rig(folder = new MemoryStateFolder()) {
  const state = wardenState(folder);
  return { state, routes: setupAnswerRoutes(new StateSetupAnswer(state), () => T1) };
}

describe('the setup answer routes', () => {
  test('the owner reads none, answers, and reads the answer', async () => {
    const { routes } = rig();
    const get = routes['GET /v1/warden/setup-answer']!;
    const put = routes['PUT /v1/warden/setup-answer']!;
    expect(JSON.parse((await get(call(owner))).body)).toEqual({ answer: 'none' });
    expect(JSON.parse((await put(call(owner, { answer: 'declined' }))).body)).toEqual({ answer: 'declined', at: T1 });
    expect(JSON.parse((await get(call(owner))).body)).toEqual({ answer: 'declined', at: T1 });
  });

  test('a ferret, a connector and a call with no credential are refused with owner_only, and nothing is written', async () => {
    const { routes, state } = rig();
    for (const route of Object.values(routes))
      for (const credential of [ferret, connector, undefined])
        await expect(
          route(call(credential, { answer: 'saved' }, credential === ferret ? 'ferret:f-lead' : 'x')),
        ).rejects.toMatchObject({
          status: 403,
          code: 'owner_only',
        });
    expect(state.folder.raw(WARDEN_SETUP_ANSWER)).toBeUndefined();
  });

  test('a bad body is refused before the store sees it: unknown word, none, an extra field, an empty one, rubbish', async () => {
    const { routes, state } = rig();
    const put = routes['PUT /v1/warden/setup-answer']!;
    for (const body of [{ answer: 'maybe' }, { answer: 'none' }, { answer: 'saved', key: 'x' }, {}, 'not json'])
      await expect(put(call(owner, body))).rejects.toMatchObject({ status: 400 });
    expect(state.folder.raw(WARDEN_SETUP_ANSWER)).toBeUndefined();
  });

  test('a damaged file answers none to a GET, and a PUT repairs it', async () => {
    const { routes, state } = rig();
    state.folder.plant(WARDEN_SETUP_ANSWER, 'rubbish');
    expect(JSON.parse((await routes['GET /v1/warden/setup-answer']!(call(owner))).body)).toEqual({ answer: 'none' });
    await routes['PUT /v1/warden/setup-answer']!(call(owner, { answer: 'skipped' }));
    expect(JSON.parse((await routes['GET /v1/warden/setup-answer']!(call(owner))).body)).toEqual({
      answer: 'skipped',
      at: T1,
    });
  });
});

describe('the setup answer across a restart', () => {
  test('declined survives a restart on the same folder, and the file holds the three fields and no secret', async () => {
    const folder = new MemoryStateFolder();
    await rig(folder).routes['PUT /v1/warden/setup-answer']!(call(owner, { answer: 'declined' }));

    // a new daemon on the same home: a new state port, a new store, new routes
    const restarted = rig(folder);
    expect(JSON.parse((await restarted.routes['GET /v1/warden/setup-answer']!(call(owner))).body)).toEqual({
      answer: 'declined',
      at: T1,
    });
    const text = restarted.state.folder.raw(WARDEN_SETUP_ANSWER) ?? '';
    expect(Object.keys(JSON.parse(text) as object).sort()).toEqual(['answer', 'at', 'format']);
    expect(text).not.toMatch(/sk-|bearer|secret|key/iu);
  });
});
