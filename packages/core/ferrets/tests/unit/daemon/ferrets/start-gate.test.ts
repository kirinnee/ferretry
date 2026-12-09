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
const later = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 5));

/** What a durable store does, in memory: the first id for a request id sticks, another digest is refused. */
function memoryReservations(): ReservationStore & { readonly held: Map<string, Reservation> } {
  const held = new Map<string, Reservation>();
  return {
    held,
    reserve: async (requestId, digest, mint) => {
      await later();
      const seen = held.get(requestId);
      if (seen !== undefined)
        return seen.digest === digest ? ok(seen.ferret) : err({ code: 'digest-mismatch' as const });
      const ferret = mint();
      held.set(requestId, { ferret, digest });
      return ok(ferret);
    },
    peek: async requestId => ok(held.get(requestId)),
  };
}

/**
 * A world with the REAL gate over a fake lifecycle service and runner. `crash()` is a daemon that died after the pane
 * existed but before the handle reached `ferret.json`: the reservation stays, the record is `starting` with no handle, the
 * pane is live in the runner.
 */
function world(options: { readonly canTell?: boolean } = {}) {
  const reservations = memoryReservations();
  const records = new Map<FerretId, FerretRecord>();
  const runner = new FakeRunner();
  runner.canTell = options.canTell ?? true;
  const spawned: FerretId[] = [];
  const attached: { ferret: FerretId; handle: string }[] = [];
  let minted = 0;
  const service: StartGateDeps['service'] = {
    start: async (
      _request: StartRequest,
      _origin: LaunchOrigin,
      admission: StartAdmission,
    ): Promise<Result<FerretId, StartFailure>> => {
      await later();
      const id = admission.ferret ?? ferretId(`unreserved-${++minted}`);
      spawned.push(id);
      const started = await runner.start({ ferret: id } as never);
      if (started.ok)
        records.set(id, { id, state: 'working', handle: started.value.handle } as unknown as FerretRecord);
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
  return { gate, reservations, records, runner, spawned, attached, T0 };
}

describe('a start with a request id', () => {
  it('should reserve the id, spawn once and answer the same ferret to a replay', async () => {
    const w = world();

    const first = await w.gate.start(REQUEST, ORIGIN, { requestId: 'r1', digest: D1 });
    const second = await w.gate.start(REQUEST, ORIGIN, { requestId: 'r1', digest: D1 });

    expect(first.ok && second.ok && first.value.ferret === second.value.ferret).toBe(true);
    expect(first.ok && first.value.replayed).toBe(false);
    expect(second.ok && second.value.replayed).toBe(true);
    expect(w.spawned).toHaveLength(1);
    expect(w.runner.starts).toBe(1);
  });

  it('should start ONE ferret when the same request id arrives twice at the same moment', async () => {
    const w = world();

    const [a, b] = await Promise.all([
      w.gate.start(REQUEST, ORIGIN, { requestId: 'r2', digest: D1 }),
      w.gate.start(REQUEST, ORIGIN, { requestId: 'r2', digest: D1 }),
    ]);

    expect(a.ok && b.ok && a.value.ferret === b.value.ferret).toBe(true);
    expect(w.runner.starts).toBe(1);
  });

  it('should refuse the same id with another digest and spawn nothing for it', async () => {
    const w = world();
    await w.gate.start(REQUEST, ORIGIN, { requestId: 'r3', digest: D1 });

    const other = await w.gate.start(REQUEST, ORIGIN, { requestId: 'r3', digest: D2 });

    expect(!other.ok && other.error.code).toBe('digest-mismatch');
    expect(w.runner.starts).toBe(1);
  });

  it('should use the digest a caller reserved with, and digest the request itself when nothing was reserved', async () => {
    const w = world();
    await w.gate.reserve('r4', D1);
    await w.gate.start(REQUEST, ORIGIN, { requestId: 'r4' });
    await w.gate.start(REQUEST, ORIGIN, { requestId: 'r5' });

    expect(w.reservations.held.get('r4')?.digest).toBe(D1);
    expect(w.reservations.held.get('r5')?.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(w.runner.starts).toBe(2);
  });
});

describe('reserve', () => {
  it('should answer the same ferret for the same id and digest, and digest-mismatch for another digest', async () => {
    const w = world();

    const first = await w.gate.reserve('r6', D1);
    const again = await w.gate.reserve('r6', D1);
    const other = await w.gate.reserve('r6', D2);

    expect(first.ok && again.ok && first.value === again.value).toBe(true);
    expect(!other.ok && other.error.code).toBe('digest-mismatch');
    expect(w.spawned).toEqual([]);
  });

  it('should hand a later start the very id it reserved', async () => {
    const w = world();
    const reserved = await w.gate.reserve('r7', D1);

    const started = await w.gate.start(REQUEST, ORIGIN, { requestId: 'r7', digest: D1 });

    expect(reserved.ok && started.ok && started.value.ferret === reserved.value).toBe(true);
    expect(w.spawned).toEqual(reserved.ok ? [reserved.value] : []);
  });
});

describe('a start replayed after a crash', () => {
  /** The daemon died after the pane existed and before the handle reached `ferret.json`. */
  async function crashed(w: ReturnType<typeof world>, requestId: string): Promise<FerretId> {
    const reserved = await w.gate.reserve(requestId, D1);
    if (!reserved.ok) throw new Error('reserve failed');
    w.runner.adoptable(reserved.value);
    w.records.set(reserved.value, { id: reserved.value, state: 'starting' } as unknown as FerretRecord);
    return reserved.value;
  }

  it('should adopt the pane the first run left: ONE ferret, attached, nothing spawned', async () => {
    const w = world();
    const ferret = await crashed(w, 'r8');

    const replay = await w.gate.start(REQUEST, ORIGIN, { requestId: 'r8', digest: D1 });

    expect(replay.ok && replay.value.ferret).toBe(ferret);
    expect(w.attached.map(a => a.ferret)).toEqual([ferret]);
    expect(w.spawned).toEqual([]);
    expect(w.runner.starts).toBe(0);
  });

  it('should spawn once under the reserved id when the runner proves there is no pane', async () => {
    const w = world();
    const reserved = await w.gate.reserve('r9', D1);
    if (!reserved.ok) throw new Error('reserve failed');
    w.records.set(reserved.value, { id: reserved.value, state: 'starting' } as unknown as FerretRecord);

    const replay = await w.gate.start(REQUEST, ORIGIN, { requestId: 'r9', digest: D1 });

    expect(replay.ok && replay.value.ferret).toBe(reserved.value);
    expect(w.spawned).toEqual([reserved.value]);
    expect(w.attached).toEqual([]);
  });

  it('should spawn NOTHING, and say so, when the runner cannot tell whether the pane is there', async () => {
    const w = world({ canTell: false });
    await crashed(w, 'r10');

    const replay = await w.gate.start(REQUEST, ORIGIN, { requestId: 'r10', digest: D1 });

    expect(!replay.ok && replay.error.code).toBe('failed');
    expect(w.spawned).toEqual([]);
    expect(w.runner.starts).toBe(0);
  });

  it('should answer the same ferret and touch nothing when it has already started', async () => {
    const w = world();
    const first = await w.gate.start(REQUEST, ORIGIN, { requestId: 'r11', digest: D1 });

    const replay = await w.gate.start(REQUEST, ORIGIN, { requestId: 'r11', digest: D1 });

    expect(first.ok && replay.ok && replay.value.ferret === first.value.ferret).toBe(true);
    expect(w.attached).toEqual([]);
    expect(w.runner.starts).toBe(1);
  });
});
