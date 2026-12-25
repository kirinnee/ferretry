import { describe, expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import type { MachineHold } from '@ferretry/kernel/contract';
import { AGENT_ORIGIN, type FerretWaiting, type StartRequest } from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { createStartGate } from '../../../../daemon/lib/ferrets/start-gate.ts';
import type { Reservation, ReservationStore } from '../../../../daemon/lib/ferrets/reservations.ts';
import { StartLine } from '../../../../daemon/lib/ferrets/start-line.ts';
import { FerretsService } from '../../../../daemon/lib/ferrets/service.ts';
import { additivesFixture } from './additives-fixture.ts';

const HELD: MachineHold = { reason: 'memory', holdStarts: true, shedOptional: true };
const OPEN: MachineHold = { reason: 'healthy', holdStarts: false, shedOptional: false };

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

describe('a replayed request id and the start line', () => {
  test('a retry while queued or while a restored release is deciding never launches it independently', async () => {
    const f = additivesFixture({ state: 'working' });
    f.ports.stateHomeHolding = async () => undefined;
    // The helper has its own id and callsign: `fern` (the fixture's) is its lead.
    const kid = ferretId('kid1');
    f.ports.newId = () => kid;
    f.ports.newName = () => 'kid1';
    let machine = HELD;
    f.ports.machineHold = () => machine;
    const files = new Map();
    const line = new StartLine({
      save: async (ferret, queued) => {
        files.set(ferret, queued);
      },
      read: async ferret => files.get(ferret),
      remove: async ferret => {
        files.delete(ferret);
      },
      show: (ferret, waiting) => f.registry.putQueued(ferret, waiting),
      now: () => T0,
    });
    f.service.bindStartLine(line);
    // A new process: nothing is "launching here", exactly the state after a daemon restart.
    const store = reservations();
    const gate = createStartGate({
      reservations: store,
      service: f.service,
      newId: () => kid,
      record: id => f.registry.get(id),
      runnerOf: () => f.runner,
      queued: id => line.has(id),
    });
    const request: StartRequest = { folder: '/work', by: 'ferret', parent: ferretId('fern') };
    const call = { principal: 'ferret:lead', requestId: 'one-request' };
    expect(await gate.start(request, AGENT_ORIGIN, call)).toEqual(ok({ ferret: kid, replayed: false }));
    expect(f.runner.starts).toBe(0);
    machine = OPEN;
    // The machine has room NOW, but only the line starts a waiting ferret: the replay must not.
    expect(await gate.start(request, AGENT_ORIGIN, call)).toEqual(ok({ ferret: kid, replayed: true }));
    expect(f.runner.starts).toBe(0);
    expect(line.size()).toBe(1);

    // A recovery attempt can choose a new free callsign; a name collision must not hide a competing launch.
    f.ports.newName = () => 'recovered-name';
    const restored = new FerretsService(f.registry, f.tokens, f.ports);
    restored.bindStartLine(line);
    const recovered = createStartGate({
      reservations: store,
      service: restored,
      newId: () => kid,
      record: id => f.registry.get(id),
      runnerOf: () => f.runner,
      queued: id => line.has(id),
    });
    const deciding = Promise.withResolvers<void>();
    const unblock = Promise.withResolvers<void>();
    let decisions = 0;
    let probes = 0;
    f.ports.decide = async () => {
      if (++decisions === 1) {
        deciding.resolve();
        await unblock.promise;
      }
      return { allow: true };
    };
    f.runner.paneOf = async () => {
      probes += 1;
      return 'gone';
    };
    const released = restored.releaseQueued(kid);
    await deciding.promise;
    const replay = await recovered.start(request, AGENT_ORIGIN, call);
    const startsDuringDecision = f.runner.starts;
    unblock.resolve();
    const outcome = await released;
    expect(replay).toEqual(ok({ ferret: kid, replayed: true }));
    expect(startsDuringDecision).toBe(0);
    expect(probes).toBe(0);
    expect(decisions).toBe(1);
    expect(outcome?.result.ok).toBe(true);
    expect(f.runner.starts).toBe(1);
    expect(line.has(kid)).toBe(false);
  });
});

describe('what the start line shows is not a declared wait', () => {
  test("the registry puts the words in the summary, and the wait monitor's and the signals' reading stays empty", () => {
    const f = additivesFixture();
    const words: FerretWaiting = { since: T0, condition: 'waits for memory, it is next, starts by itself' };
    f.registry.putQueued(f.id, words);
    expect(f.registry.summary(f.id)?.waiting).toEqual(words);
    expect(f.registry.waitingOf(f.id)).toBeUndefined();
    // a declared wait wins while the ferret has one, and the line's words come back when it ends
    const declared: FerretWaiting = { since: T0, condition: 'CI' };
    f.registry.putWaiting(f.id, declared);
    expect(f.registry.summary(f.id)?.waiting).toEqual(declared);
    f.registry.putWaiting(f.id, undefined);
    expect(f.registry.summary(f.id)?.waiting).toEqual(words);
    f.registry.putQueued(f.id, undefined);
    expect(f.registry.summary(f.id)?.waiting).toBeUndefined();
  });
});
