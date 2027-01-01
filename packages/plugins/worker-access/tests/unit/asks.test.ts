import { describe, expect, test } from 'bun:test';
import type { AskId } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import { ASK_KEY, asksOf } from '../../daemon/adapters/asks.ts';
import { ferretsOf } from '../../daemon/adapters/ferrets.ts';
import { PRESS, proof, settle, WILLOW, world } from '../support/world.ts';

/** The question over the agenda's own stub, which refuses words the owner could not understand, and the ferrets' roster as it answers. */
async function asked() {
  const store = new StubAsksV2Store();
  store.tellers.add('worker-access');
  const agenda = new StubAsksV2(store, 'worker-access');
  const given = world(undefined, asksOf(agenda));
  await given.access.start();
  const answer = await given.access.ask(WILLOW, {
    worker: 'office-box',
    minutes: 240,
    why: 'Read why the database is slow.',
  });
  if (answer.kind !== 'asked') throw new Error(JSON.stringify(answer));
  return { ...given, store, agenda, ask: answer.ask };
}

describe('the question on the agenda', () => {
  test('stands as the daemon’s, for the ferret that asks, under this plugin’s own key', async () => {
    const { store, agenda, ask } = await asked();
    expect(await agenda.show(ask as AskId)).toMatchObject({
      type: 'task',
      state: 'open',
      from: WILLOW,
      title: 'Willow wants to run commands on office-box',
    });
    expect([...store.raiseKeys.keys()].every(key => key.includes(ASK_KEY))).toBe(true);
  });

  test('is closed by the answer, and the ferret is told once', async () => {
    const { access, agenda, ask, phone, store } = await asked();
    await access.answer(ask, { say: 'yes', press: PRESS, minutes: 240, proof }, phone);
    await settle();
    expect((await agenda.show(ask as AskId))?.state).not.toBe('open');
    expect(store.told.size).toBe(1);
  });

  test('closed on the agenda itself, it is a No', async () => {
    const { access, agenda, ask } = await asked();
    await agenda.close(ask as AskId, { reason: 'dismissed' } as never, { requestId: 'owner', by: 'owner' } as never);
    await access.asksChanged(ask);
    expect((await access.view()).asks).toEqual([]);
    expect(access.mine(WILLOW).workers[0]?.stands).toBe('no');
  });
});

describe('how a ferret stands', () => {
  const stands = async (found: unknown, whole: boolean | 'not said' = true) =>
    await ferretsOf({
      get: async () => {
        if (found instanceof Error) throw found;
        return found as never;
      },
      mayTouch: () => false,
      ...(whole === 'not said' ? {} : { rosterComplete: async () => whole }),
    } as never).stands(WILLOW as FerretId);

  test.each([
    ['runs', { state: 'running' }, 'here'],
    ['was stopped', { state: 'stopped', cause: { kind: 'stopped' } }, 'chosen-end'],
    ['finished', { state: 'stopped', cause: { kind: 'completed' } }, 'chosen-end'],
    ['crashed', { state: 'stopped', cause: { kind: 'crashed' } }, 'here'],
    ['could not be read', new Error('no'), 'here'],
    ['is not in a whole roster', undefined, 'gone'],
  ])('one that %s', async (_name, found, want) => {
    expect(await stands(found)).toBe(want as never);
  });

  test('one that is not in a roster still being read is not gone', async () => {
    expect(await stands(undefined, false)).toBe('here');
    // A roster that does not say whether it is whole is not taken for whole.
    expect(await stands(undefined, 'not said')).toBe('here');
  });
});
