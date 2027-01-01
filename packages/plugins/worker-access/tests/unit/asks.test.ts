import { describe, expect, test } from 'bun:test';
import type { AskId } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import { WORKER_NAME_MAX } from '@ferretry/plugin-remotes/contract';
import { ASK_KEY, asksOf } from '../../daemon/adapters/asks.ts';
import { ferretsOf } from '../../daemon/adapters/ferrets.ts';
import { LAB, OFFICE, OTHER, PRESS, proof, settle, WILLOW, world } from '../support/world.ts';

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

  test('holds to the rules of a notice with the longest words a ferret and a computer can give', async () => {
    const store = new StubAsksV2Store();
    store.tellers.add('worker-access');
    const agenda = new StubAsksV2(store, 'worker-access');
    const given = world(undefined, asksOf(agenda));
    given.linked.splice(
      0,
      2,
      ...[OFFICE, LAB].map(id => ({
        id,
        name: 'n'.repeat(WORKER_NAME_MAX),
        user: 'u'.repeat(WORKER_NAME_MAX),
        reaches: 'reaches it '.repeat(14).trim(),
        can: ['run'],
        relay: true,
      })),
    );
    // And the longest name one can be added under.
    for (const id of [OFFICE, LAB]) given.addedAs[id] = 'a'.repeat(100);
    await given.access.start();
    // The stub refuses words that break a rule, so an answer of this kind is the proof.
    for (const ferret of [OTHER, WILLOW]) {
      given.names[WILLOW] = 'willow of the long meadow beside the river';
      const asked = await given.access.ask(ferret, {
        worker: OFFICE,
        minutes: 1_440,
        why: 'because '.repeat(37).trim(),
      });
      if (asked.kind !== 'asked') throw new Error(JSON.stringify(asked));
      expect((await agenda.show(asked.ask as AskId))?.title).toContain('(…AAAA)');
    }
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
    expect((await access.mine(WILLOW)).workers[0]?.stands).toBe('no');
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
