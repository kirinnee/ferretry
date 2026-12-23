import { describe, expect, it } from 'bun:test';
import { err, ok, type Result } from '@ferretry/std';
import type { FerretId, FerretRecord, LaunchOrigin, StartFailure, StartRequest } from '../../../../contract/index.ts';
import { FakeRunner, ferretId, T0 } from '../../../../contract/testing/index.ts';
import type { StartAdmission } from '../../../../daemon/lib/ferrets/start-admission.ts';
import { createStartGate, type StartGateDeps } from '../../../../daemon/lib/ferrets/start-gate.ts';
import type { Reservation, ReservationStore } from '../../../../daemon/lib/ferrets/reservations.ts';

const ORIGIN = { kind: 'daemon' } as unknown as LaunchOrigin;
const REQUEST = { folder: '/work/a', prompt: 'go', by: 'board' } as StartRequest;
const D1 = 'a'.repeat(64);
const D2 = 'b'.repeat(64);
const P = 'plugin:board';
const Q = 'http:ferret:other';
const later = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 5));

/** What a durable store does, in memory: per principal, the first id for a request id sticks, another digest is refused. */
function memoryReservations(): ReservationStore & { readonly held: Map<string, Reservation> } {
  const held = new Map<string, Reservation>();
  const bound = new Map<string, string>();
  const key = (principal: string, requestId: string): string => `${principal}\u0000${requestId}`;
  return {
    held,
    reserve: async (principal, requestId, digest, mint) => {
      await later();
      const seen = held.get(key(principal, requestId));
      if (seen !== undefined)
        return seen.digest === digest ? ok(seen.ferret) : err({ code: 'digest-mismatch' as const });
      const ferret = mint();
      held.set(key(principal, requestId), { ferret, digest, spawned: false });
      return ok(ferret);
    },
    peek: async (principal, requestId) => ok(held.get(key(principal, requestId))),
    bind: async (principal, requestId, digest) => {
      const seen = bound.get(key(principal, requestId));
      if (seen !== undefined && seen !== digest) return err({ code: 'digest-mismatch' as const });
      bound.set(key(principal, requestId), digest);
      return ok(undefined);
    },
    markSpawned: async (principal, requestId) => {
      const seen = held.get(key(principal, requestId));
      if (seen !== undefined) held.set(key(principal, requestId), { ...seen, spawned: true });
      return ok(undefined);
    },
    list: async (principal, prefix) =>
      ok(
        [...held]
          .filter(([each]) => each.startsWith(`${principal}\u0000${prefix}`))
          .map(([each, seen]) => ({ ...seen, requestId: each.slice(principal.length + 1) })),
      ),
  };
}

/**
 * A world with the REAL gate over a fake lifecycle service and runner. `crash()` is a daemon that died after the pane
 * existed but before the handle reached `ferret.json`: the reservation stays, the record is `starting` with no handle, the
 * pane is live in the runner.
 */
function world(options: { readonly canTell?: boolean; readonly detach?: boolean } = {}) {
  const reservations = memoryReservations();
  const records = new Map<FerretId, FerretRecord>();
  const runner = new FakeRunner();
  runner.canTell = options.canTell ?? true;
  const spawned: FerretId[] = [];
  const origins = new Map<FerretId, LaunchOrigin>();
  const attached: { ferret: FerretId; handle: string }[] = [];
  let minted = 0;
  const service: StartGateDeps['service'] = {
    start: async (
      _request: StartRequest,
      origin: LaunchOrigin,
      admission: StartAdmission,
    ): Promise<Result<FerretId, StartFailure>> => {
      await later();
      const id = admission.ferret ?? ferretId(`unreserved-${++minted}`);
      spawned.push(id);
      origins.set(id, origin);
      const launch = async () => {
        const started = await runner.start({ ferret: id } as never);
        if (started.ok)
          records.set(id, { id, state: 'working', handle: started.value.handle } as unknown as FerretRecord);
      };
      if (options.detach === true) {
        // `--detach`: answered once recorded `starting`; the launch goes on after.
        records.set(id, { id, state: 'starting' } as unknown as FerretRecord);
        void later().then(launch);
        return ok(id);
      }
      await launch();
      return ok(id);
    },
    attach: async (ferret, handle) => {
      attached.push({ ferret, handle });
      const record = records.get(ferret);
      if (record !== undefined) records.set(ferret, { ...record, state: 'working', handle } as FerretRecord);
      return ok(ferret);
    },
  };
  const gate = createStartGate({
    reservations,
    service,
    newId: () => ferretId(`f${++minted}`),
    record: ferret => records.get(ferret),
    runnerOf: () => runner,
  });
  return { gate, reservations, records, runner, spawned, attached, origins, T0 };
}

describe('a start with a request id', () => {
  it('should reserve the id, spawn once and answer the same ferret to a replay', async () => {
    const w = world();

    const first = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r1', digest: D1 });
    const second = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r1', digest: D1 });

    expect(first.ok && second.ok && first.value.ferret === second.value.ferret).toBe(true);
    expect(first.ok && first.value.replayed).toBe(false);
    expect(second.ok && second.value.replayed).toBe(true);
    expect(w.spawned).toHaveLength(1);
    expect(w.runner.starts).toBe(1);
  });

  it('should start ONE ferret when the same request id arrives twice at the same moment', async () => {
    const w = world();

    const [a, b] = await Promise.all([
      w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r2', digest: D1 }),
      w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r2', digest: D1 }),
    ]);

    expect(a.ok && b.ok && a.value.ferret === b.value.ferret).toBe(true);
    expect(w.runner.starts).toBe(1);
  });

  it('should refuse the same id with another digest and spawn nothing for it', async () => {
    const w = world();
    await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r3', digest: D1 });

    const other = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r3', digest: D2 });

    expect(!other.ok && other.error.code).toBe('digest-mismatch');
    expect(w.runner.starts).toBe(1);
  });

  it('should use the digest a caller reserved with, and digest the request itself when nothing was reserved', async () => {
    const w = world();
    await w.gate.reserve(P, 'r4', D1);
    await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r4' });
    await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r5' });

    expect(w.reservations.held.get(`${P}\u0000r4`)?.digest).toBe(D1);
    expect(w.reservations.held.get(`${P}\u0000r5`)?.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(w.runner.starts).toBe(2);
  });
});

describe('reserve', () => {
  it('should answer the same ferret for the same id and digest, and digest-mismatch for another digest', async () => {
    const w = world();

    const first = await w.gate.reserve(P, 'r6', D1);
    const again = await w.gate.reserve(P, 'r6', D1);
    const other = await w.gate.reserve(P, 'r6', D2);

    expect(first.ok && again.ok && first.value === again.value).toBe(true);
    expect(!other.ok && other.error.code).toBe('digest-mismatch');
    expect(w.spawned).toEqual([]);
  });

  it('should hand a later start the very id it reserved', async () => {
    const w = world();
    const reserved = await w.gate.reserve(P, 'r7', D1);

    const started = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r7', digest: D1 });

    expect(reserved.ok && started.ok && started.value.ferret === reserved.value).toBe(true);
    expect(w.spawned).toEqual(reserved.ok ? [reserved.value] : []);
  });
});

describe('a start replayed after a crash', () => {
  /** The daemon died after the pane existed and before the handle reached `ferret.json`. */
  async function crashed(w: ReturnType<typeof world>, requestId: string): Promise<FerretId> {
    const reserved = await w.gate.reserve(P, requestId, D1);
    if (!reserved.ok) throw new Error('reserve failed');
    w.runner.adoptable(reserved.value);
    w.records.set(reserved.value, { id: reserved.value, state: 'starting' } as unknown as FerretRecord);
    return reserved.value;
  }

  it('should adopt the pane the first run left: ONE ferret, attached, nothing spawned', async () => {
    const w = world();
    const ferret = await crashed(w, 'r8');

    const replay = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r8', digest: D1 });

    expect(replay.ok && replay.value.ferret).toBe(ferret);
    expect(w.attached.map(a => a.ferret)).toEqual([ferret]);
    expect(w.spawned).toEqual([]);
    expect(w.runner.starts).toBe(0);
  });

  it('should spawn once under the reserved id when the runner proves there is no pane', async () => {
    const w = world();
    const reserved = await w.gate.reserve(P, 'r9', D1);
    if (!reserved.ok) throw new Error('reserve failed');
    w.records.set(reserved.value, { id: reserved.value, state: 'starting' } as unknown as FerretRecord);

    const replay = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r9', digest: D1 });

    expect(replay.ok && replay.value.ferret).toBe(reserved.value);
    expect(w.spawned).toEqual([reserved.value]);
    expect(w.attached).toEqual([]);
  });

  it('should spawn NOTHING, and say so, when the runner cannot tell whether the pane is there', async () => {
    const w = world({ canTell: false });
    await crashed(w, 'r10');

    const replay = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r10', digest: D1 });

    expect(!replay.ok && replay.error.code).toBe('failed');
    expect(w.spawned).toEqual([]);
    expect(w.runner.starts).toBe(0);
  });

  it('should never ask the local runner about a ferret on a linked machine: its launch is that machine’s', async () => {
    const w = world();
    const ferret = await crashed(w, 'r12');
    w.records.set(ferret, { id: ferret, state: 'starting', machine: 'h1' } as unknown as FerretRecord);

    const replay = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r12', digest: D1 });

    expect(replay.ok && replay.value.ferret).toBe(ferret);
    expect(w.attached).toEqual([]);
    expect(w.spawned).toEqual([]);
  });

  it('should answer the same ferret and touch nothing when it has already started', async () => {
    const w = world();
    const first = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r11', digest: D1 });

    const replay = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'r11', digest: D1 });

    expect(first.ok && replay.ok && replay.value.ferret === first.value.ferret).toBe(true);
    expect(w.attached).toEqual([]);
    expect(w.runner.starts).toBe(1);
  });
});

describe('a request id belongs to the principal that asked', () => {
  it('should give another principal the same request id its OWN namespace: no takeover, no squat', async () => {
    const w = world();

    const mine = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'shared', digest: D1 });
    const theirs = await w.gate.start(REQUEST, ORIGIN, { principal: Q, requestId: 'shared', digest: D2 });

    expect(mine.ok && theirs.ok && mine.value.ferret !== theirs.value.ferret).toBe(true);
    expect(theirs.ok && theirs.value.replayed).toBe(false);
    expect(w.spawned).toHaveLength(2);
  });

  it('should not let another principal squat a reserved id', async () => {
    const w = world();
    const reserved = await w.gate.reserve(P, 'squat', D1);

    const squat = await w.gate.start(REQUEST, ORIGIN, { principal: Q, requestId: 'squat', digest: D2 });
    const again = await w.gate.reserve(P, 'squat', D1);

    expect(squat.ok && reserved.ok && squat.value.ferret !== reserved.value).toBe(true);
    expect(reserved.ok && again.ok && again.value === reserved.value).toBe(true);
  });

  it('should refuse the same principal and id with another body, origin or parent, and spawn nothing for it', async () => {
    const w = world();
    await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'bound' });

    const body = await w.gate.start({ ...REQUEST, prompt: 'other' }, ORIGIN, { principal: P, requestId: 'bound' });
    const origin = await w.gate.start(REQUEST, { kind: 'person' } as unknown as LaunchOrigin, {
      principal: P,
      requestId: 'bound',
    });
    const parent = await w.gate.start({ ...REQUEST, parent: ferretId('lead') }, ORIGIN, {
      principal: P,
      requestId: 'bound',
    });

    for (const refused of [body, origin, parent]) expect(!refused.ok && refused.error.code).toBe('digest-mismatch');
    expect(w.spawned).toHaveLength(1);
  });

  it('should never adopt the digest a reservation holds for a start of another body or origin', async () => {
    const w = world();
    await w.gate.reserve(P, 'held', D1);
    await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'held' });

    const other = await w.gate.start({ ...REQUEST, prompt: 'swapped' }, ORIGIN, { principal: P, requestId: 'held' });

    expect(!other.ok && other.error.code).toBe('digest-mismatch');
  });

  it('should keep the origin of the start that reserved: a replay never rewrites it', async () => {
    const w = world();
    const first = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'origin' });
    await w.gate.start(REQUEST, { kind: 'person' } as unknown as LaunchOrigin, { principal: P, requestId: 'origin' });

    expect(first.ok && w.origins.get(first.value.ferret)).toEqual(ORIGIN);
    expect(w.spawned).toHaveLength(1);
  });
});

describe('a detached start retried while it is still launching', () => {
  it('should answer the replay as in flight: one launch, the record keeps its handle', async () => {
    const w = world({ detach: true });

    const first = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'det' });
    const replay = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'det' });
    await later();
    await later();
    await later();

    expect(first.ok && replay.ok && replay.value.ferret === first.value.ferret).toBe(true);
    expect(replay.ok && replay.value.replayed).toBe(true);
    expect(w.spawned).toHaveLength(1);
    expect(w.runner.starts).toBe(1);
    expect(w.attached).toEqual([]);
    expect(first.ok && w.records.get(first.value.ferret)?.handle).toBeDefined();
  });
});

describe('a request id whose ferret is gone or never ran', () => {
  it('should answer a refusal, not a new ferret, when the record was removed after the start', async () => {
    const w = world();
    const first = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'rm' });
    if (!first.ok) throw new Error('start failed');
    w.records.delete(first.value.ferret);

    const replay = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'rm' });

    expect(!replay.ok && replay.error.code).toBe('refused');
    expect(w.spawned).toHaveLength(1);
    expect(w.runner.starts).toBe(1);
  });

  it('should still spawn when a reservation never got a record (the start failed before it)', async () => {
    const w = world();
    await w.gate.reserve(P, 'early', D1);

    const started = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'early', digest: D1 });

    expect(started.ok && started.value.replayed).toBe(false);
    expect(w.spawned).toHaveLength(1);
  });

  it('should answer a failure, never success, for a ferret whose launch failed before it ran', async () => {
    const w = world();
    const reserved = await w.gate.reserve(P, 'cut', D1);
    if (!reserved.ok) throw new Error('reserve failed');
    w.records.set(reserved.value, {
      id: reserved.value,
      state: 'stopped',
      cause: { kind: 'start_failed' },
    } as unknown as FerretRecord);

    const replay = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId: 'cut', digest: D1 });

    expect(!replay.ok && replay.error).toMatchObject({ code: 'failed', over: true });
    expect(w.spawned).toEqual([]);
  });

  it('F13803 should not call a failed start over when its ferret may still run on a linked machine, or kept its pane', async () => {
    for (const [requestId, kept] of [
      ['linked', { machine: 'm-1' }],
      ['pane', { handle: 'pane-1' }],
    ] as const) {
      const w = world();
      const reserved = await w.gate.reserve(P, requestId, D1);
      if (!reserved.ok) throw new Error('reserve failed');
      w.records.set(reserved.value, {
        id: reserved.value,
        state: 'stopped',
        cause: { kind: 'start_failed' },
        ...kept,
      } as unknown as FerretRecord);

      const replay = await w.gate.start(REQUEST, ORIGIN, { principal: P, requestId, digest: D1 });

      expect(replay.ok ? undefined : 'over' in replay.error).not.toBe(true);
      expect(w.spawned).toEqual([]);
    }
  });

  it('should read a reservation without ever starting anything: reserved, launched, gone, or nothing', async () => {
    const w = world();
    expect(await w.gate.reservationOf(P, 'r9')).toBeUndefined();

    const reserved = await w.gate.reserve(P, 'r9', D1);
    if (!reserved.ok) throw new Error('reserve failed');
    expect(await w.gate.reservationOf(P, 'r9')).toEqual({ requestId: 'r9', ferret: reserved.value, state: 'reserved' });

    await w.reservations.markSpawned(P, 'r9');
    expect((await w.gate.reservationOf(P, 'r9'))?.state).toBe('gone');
    w.records.set(reserved.value, { id: reserved.value, state: 'working' } as unknown as FerretRecord);
    expect((await w.gate.reservationOf(P, 'r9'))?.state).toBe('launched');
    w.records.set(reserved.value, { id: reserved.value, state: 'stopped' } as unknown as FerretRecord);
    expect((await w.gate.reservationOf(P, 'r9'))?.state).toBe('gone');
    // it ran: a record that ended `start_failed` with a handle was past its launch
    w.records.set(reserved.value, {
      id: reserved.value,
      state: 'stopped',
      cause: { kind: 'start_failed' },
      handle: 'pane-1',
    } as unknown as FerretRecord);
    expect((await w.gate.reservationOf(P, 'r9'))?.state).toBe('gone');
    // its launch never ran: ended `start_failed` with no handle (a start under the same id answers that again)
    w.records.set(reserved.value, {
      id: reserved.value,
      state: 'stopped',
      cause: { kind: 'start_failed' },
    } as unknown as FerretRecord);
    expect((await w.gate.reservationOf(P, 'r9'))?.state).toBe('failed');
    expect(w.spawned).toEqual([]);
  });

  it('should list the reservations of a prefix for ONE principal, each with its state', async () => {
    const w = world();
    const a = await w.gate.reserve(P, 'work:F1:1', D1);
    await w.gate.reserve(P, 'other:F1:1', D1);
    await w.gate.reserve('someone-else', 'work:F9:1', D1);
    if (!a.ok) throw new Error('reserve failed');
    w.records.set(a.value, { id: a.value, state: 'working' } as unknown as FerretRecord);

    expect(await w.gate.reservationsWith(P, 'work:')).toEqual([
      { requestId: 'work:F1:1', ferret: a.value, state: 'launched' },
    ]);
    expect(await w.gate.reservationsWith(P, 'none:')).toEqual([]);
  });

  it('should REJECT, never answer "none", when the reservations cannot be read', async () => {
    const w = world();
    const broken = createStartGate({
      reservations: {
        ...w.reservations,
        peek: async () => err({ code: 'failed', reason: 'the reservations are down' }) as never,
        list: async () => err({ code: 'failed', reason: 'the reservations are down' }) as never,
      },
      service: {} as never,
      newId: () => ferretId('x'),
      record: () => undefined,
      runnerOf: () => w.runner,
    });

    await expect(broken.reservationOf(P, 'r')).rejects.toThrow('the reservations are down');
    await expect(broken.reservationsWith(P, 'r')).rejects.toThrow('the reservations are down');
  });

  it('should refuse, and spawn nothing, a request that cannot be digested', async () => {
    const w = world();
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    const refused = await w.gate.start({ ...REQUEST, options: circular } as unknown as StartRequest, ORIGIN, {
      principal: P,
      requestId: 'loop',
    });

    expect(!refused.ok && refused.error.code).toBe('refused');
    expect(w.spawned).toEqual([]);
  });
});
