import { expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import type { MachineHold } from '@ferretry/kernel/contract';
import type { StartRequest } from '../../../../contract/index.ts';
import { AGENT_ORIGIN, DAEMON_ORIGIN, PERSON_ORIGIN } from '../../../../contract/index.ts';
import { machineStartRefusal } from '../../../../daemon/lib/ferrets/machine-start-hold.ts';
import { createStartGate } from '../../../../daemon/lib/ferrets/start-gate.ts';
import type { Reservation, ReservationStore } from '../../../../daemon/lib/ferrets/reservations.ts';
import { additivesFixture } from './additives-fixture.ts';

const reading = (reason: MachineHold['reason'] = 'disk', held = true): MachineHold => ({
  reason,
  holdStarts: held,
  shedOptional: held,
});
const callers: StartRequest['by'][] = ['owner', 'ferret', 'pack', 'board', 'warden', 'loop'];
for (const by of callers)
  for (const origin of [PERSON_ORIGIN, AGENT_ORIGIN, DAEMON_ORIGIN])
    for (const held of [false, true]) {
      test(`${by} for ${origin.kind}, hold=${held}: only a person's own new start bypasses the hold`, async () => {
        const f = additivesFixture({ empty: true });
        f.ports.stateHomeHolding = async () => undefined;
        f.ports.machineHold = () => reading('disk', held);
        let names = 0;
        f.ports.newName = () => {
          names++;
          return 'fern';
        };
        const result = await f.service.start({ folder: '/work', by }, origin);
        const blocked = held && origin.kind !== 'person';
        expect(result.ok).toBe(!blocked);
        expect(f.runner.starts).toBe(blocked ? 0 : 1);
        expect(names).toBe(blocked ? 0 : 1);
        expect(f.registry.list()).toHaveLength(blocked ? 0 : 1);
        if (!result.ok)
          expect(result.error).toEqual({
            code: 'runner_unavailable',
            reason: 'The disk is nearly full; try again in a few minutes.',
          });
      });
    }
test.each([
  ['disk', 'The disk is nearly full'],
  ['memory', 'Memory is low'],
  ['daemon-memory', 'Ferretry itself is using a lot of memory'],
  ['load', 'The machine is overloaded'],
  ['delay', 'The machine is overloaded'],
] as const)('%s has a retryable plain-language refusal', (reason, sentence) => {
  expect(machineStartRefusal(AGENT_ORIGIN, false, () => reading(reason))).toEqual({
    code: 'runner_unavailable',
    reason: `${sentence}; try again in a few minutes.`,
  });
});
test.each([
  [19.97, 24, '19 GB free, new ferrets wait for 24 GB'],
  [4.26, 6, '4.2 GB free, new ferrets wait for 6 GB'],
  [0.31, 0.44, '0.3 GB free, new ferrets wait for 0.5 GB'],
] as const)('a full disk with %d GB free says that, and what it waits for', (free, want, words) => {
  const disk = { freeBytes: free * 1024 ** 3, wantBytes: want * 1024 ** 3 };
  expect(machineStartRefusal(AGENT_ORIGIN, false, () => ({ ...reading(), disk }))?.reason).toBe(
    `The disk is nearly full: ${words}; try again in a few minutes.`,
  );
});
test('absent, unreadable, healthy and unknown opinions do not hold a start', () => {
  for (const read of [
    undefined,
    () => undefined,
    () => reading('unknown'),
    () => reading('healthy'),
    () => {
      throw new Error('unreadable');
    },
  ])
    expect(machineStartRefusal(AGENT_ORIGIN, false, read)).toBeUndefined();
  expect(
    machineStartRefusal(PERSON_ORIGIN, false, () => {
      throw new Error('must not read');
    }),
  ).toBeUndefined();
  expect(
    machineStartRefusal(AGENT_ORIGIN, true, () => {
      throw new Error('must not read');
    }),
  ).toBeUndefined();
});
test.each([AGENT_ORIGIN, DAEMON_ORIGIN, PERSON_ORIGIN])(
  'resume and core recovery for $kind never read the start hold',
  async origin => {
    const f = additivesFixture();
    f.ports.stateHomeHolding = async () => undefined;
    let reads = 0;
    f.ports.machineHold = () => {
      reads++;
      return reading();
    };
    expect(await f.service.start({ folder: '/work', by: 'loop' }, AGENT_ORIGIN)).toMatchObject({
      ok: false,
      error: { code: 'runner_unavailable' },
    });
    reads = 0;
    expect((await f.service.resume(f.id, undefined, { origin, automatic: origin.kind === 'daemon' })).ok).toBe(true);
    expect(reads).toBe(0);
    expect(f.runner.starts).toBe(1);
  },
);
function reservations(): ReservationStore {
  let held: Reservation | undefined;
  let bound: string | undefined;
  return {
    peek: async () => ok(held),
    list: async () => ok([]),
    reserve: async (_principal, _requestId, digest, mint) => {
      held ??= { digest, ferret: mint(), spawned: false };
      return ok(held.ferret);
    },
    bind: async (_principal, _requestId, digest) => {
      if (bound !== undefined && bound !== digest) return err({ code: 'digest-mismatch' });
      bound = digest;
      return ok(undefined);
    },
    markSpawned: async () => {
      if (held) held = { ...held, spawned: true };
      return ok(undefined);
    },
  };
}
test('a held request id works later, and its successful replay under hold does not start twice', async () => {
  const f = additivesFixture({ empty: true });
  f.ports.stateHomeHolding = async () => undefined;
  let hold = true;
  f.ports.machineHold = () => reading('disk', hold);
  const gate = createStartGate({
    reservations: reservations(),
    service: f.service,
    newId: () => f.id,
    record: id => f.registry.get(id),
    runnerOf: () => f.runner,
  });
  const request: StartRequest = { folder: '/work', by: 'loop' };
  const call = { principal: 'plugin:loops', requestId: 'same-request' };
  expect(await gate.start(request, AGENT_ORIGIN, call)).toMatchObject({
    ok: false,
    error: { code: 'runner_unavailable' },
  });
  expect(f.registry.list()).toEqual([]);
  expect(f.runner.starts).toBe(0);
  hold = false;
  expect(await gate.start(request, AGENT_ORIGIN, call)).toEqual(ok({ ferret: f.id, replayed: false }));
  hold = true;
  expect(await gate.start(request, AGENT_ORIGIN, call)).toEqual(ok({ ferret: f.id, replayed: true }));
  expect(f.runner.starts).toBe(1);
});
test('an admitted interrupted start with an existing record is recovery under hold', async () => {
  const f = additivesFixture({ state: 'starting' });
  f.ports.stateHomeHolding = async () => undefined;
  f.ports.machineHold = () => reading();
  expect(await f.service.start({ folder: '/work', by: 'loop', name: 'fern' }, AGENT_ORIGIN, { ferret: f.id })).toEqual(
    ok(f.id),
  );
  expect(f.runner.starts).toBe(1);
});
