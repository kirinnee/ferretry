import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { PERSON_ORIGIN, type FerretRecord } from '../../../../contract/index.ts';
import { REMOTE_START_REFUSAL } from '../../../../daemon/lib/remote/index.ts';
import type { RemoteFerrets, RemoteOutcome } from '../../../../daemon/lib/remote/index.ts';
import { fixture } from '../../../support/daemon/last-snapshot-stop-fixture.ts';

/** A ferret recorded as living on machine `h1`, idle, with a remote that answers `outcome` and says what it was asked. */
function onMachine(outcome: RemoteOutcome | undefined) {
  const f = fixture();
  const asked: string[] = [];
  const base = f.registry.get(f.id) as FerretRecord;
  f.registry.put({ ...base, machine: 'h1', state: 'idle' });
  if (outcome !== undefined)
    f.service.bindRemote({
      stop: async (ferret: string, how: string) => {
        asked.push(`stop ${ferret} ${how}`);
        return outcome;
      },
      restart: async (ferret: string) => {
        asked.push(`restart ${ferret}`);
        return outcome;
      },
    } as unknown as RemoteFerrets);
  return { ...f, asked };
}

describe('the neighbours hear that a ferret is stopping only once its machine agreed', () => {
  for (const [outcome, heard] of [
    [{ outcome: 'done' }, 1],
    [{ outcome: 'removed' }, 1],
    [{ outcome: 'unreachable' }, 0],
    [{ outcome: 'refused', reason: 'no' }, 0],
  ] as const)
    test(`a machine that says ${outcome.outcome}: ${heard} announcement`, async () => {
      const f = onMachine(outcome);
      const told: string[] = [];
      f.ports.stopping = ferret => void told.push(ferret);
      await f.service.stop(f.id, 'now').catch(() => undefined);
      expect(told).toHaveLength(heard);
    });

  test('a ferret on this machine is announced as before', async () => {
    const f = fixture();
    const told: string[] = [];
    f.ports.stopping = ferret => void told.push(ferret);
    await f.live('x');
    await f.service.stop(f.id, 'now');
    expect(told).toEqual([f.id]);
  });
});

describe('stop of a ferret on another machine', () => {
  test('asks its machine and settles the record stopped; no local pane is touched', async () => {
    const f = onMachine({ outcome: 'done' });
    await f.service.stop(f.id, 'polite', 'done for today');
    expect(f.asked).toEqual([`stop ${f.id} polite`]);
    expect(f.registry.get(f.id)?.state).toBe('stopped');
    expect(f.events).toEqual([]);
  });

  test('a machine Gate removed will never answer: the record is settled here', async () => {
    const f = onMachine({ outcome: 'removed' });
    await f.service.stop(f.id, 'now');
    expect(f.registry.get(f.id)?.state).toBe('stopped');
  });

  test('an unreachable machine is not waited for: the person is told, and the ferret stays as it was', async () => {
    const f = onMachine({ outcome: 'unreachable', since: '2026-11-06T09:00:00.000Z' as never });
    const error = await f.service.stop(f.id, 'now').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(503);
    expect((error as ApiError).message).toBe(
      'that machine is unreachable since 2026-11-06T09:00:00.000Z; nothing was stopped',
    );
    expect(f.registry.get(f.id)?.state).toBe('idle');
  });

  test('a machine that never linked says only that it is unreachable', async () => {
    const f = onMachine({ outcome: 'unreachable' });
    const error = (await f.service.stop(f.id, 'now').catch((caught: unknown) => caught)) as ApiError;
    expect(error.message).toBe('that machine is unreachable; nothing was stopped');
  });

  test('a machine that says no gives its reason, and the ferret stays as it was', async () => {
    const f = onMachine({ outcome: 'refused', reason: 'that machine cannot run or stop ferrets yet' });
    const error = (await f.service.stop(f.id, 'now').catch((caught: unknown) => caught)) as ApiError;
    expect(error.status).toBe(409);
    expect(error.message).toBe('that machine cannot run or stop ferrets yet');
    expect(f.registry.get(f.id)?.state).toBe('idle');
  });

  test('a daemon with no remote ferrets says so rather than touching a local pane', async () => {
    const f = onMachine(undefined);
    const error = (await f.service.stop(f.id, 'now').catch((caught: unknown) => caught)) as ApiError;
    expect(error.status).toBe(503);
    expect(error.code).toBe('plugin_unavailable');
    expect(f.registry.get(f.id)?.state).toBe('idle');
  });
});

describe('restart of a ferret on another machine', () => {
  test('asks its machine and records the ferret as starting', async () => {
    const f = onMachine({ outcome: 'done' });
    const result = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    expect(result).toEqual({ ok: true, value: f.id });
    expect(f.asked).toEqual([`restart ${f.id}`]);
    expect(f.registry.get(f.id)?.state).toBe('starting');
    expect(f.events).toEqual([]);
  });

  test('an unreachable machine refuses with since', async () => {
    const f = onMachine({ outcome: 'unreachable', since: '2026-11-06T09:00:00.000Z' as never });
    const result = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'refused',
        reason: 'that machine is unreachable since 2026-11-06T09:00:00.000Z; nothing was restarted',
      },
    });
  });

  test('a removed machine cannot restart it', async () => {
    const f = onMachine({ outcome: 'removed' });
    const result = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    expect(result).toEqual({
      ok: false,
      error: { code: 'refused', reason: 'that machine was removed, so this ferret cannot be restarted' },
    });
  });

  test('a machine that says no gives its reason', async () => {
    const f = onMachine({ outcome: 'refused', reason: 'that machine cannot run or stop ferrets yet' });
    const result = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    expect(result).toEqual({
      ok: false,
      error: { code: 'refused', reason: 'that machine cannot run or stop ferrets yet' },
    });
  });
});

describe('start on another machine', () => {
  test('is refused with a plain sentence until the host runs ferrets', async () => {
    const f = fixture();
    const result = await f.service.start({ folder: '/work', by: 'owner', machine: 'h1' }, PERSON_ORIGIN);
    expect(result).toEqual({ ok: false, error: { code: 'refused', reason: REMOTE_START_REFUSAL } });
    expect(REMOTE_START_REFUSAL).toBe('starting a ferret on another machine is not available yet');
  });
});

describe('a remote ferret is stopped by the same service as a local one', () => {
  test('the cause is written before the machine is asked, so a stop sticks the same way', async () => {
    const f = onMachine(undefined);
    const order: string[] = [];
    f.ports.causes = {
      stopped: async () => {
        order.push('cause');
        return true;
      },
    } as never;
    f.service.bindRemote({
      stop: async () => {
        order.push('machine');
        return { outcome: 'done' };
      },
    } as unknown as RemoteFerrets);
    await f.service.stop(f.id, 'now', 'because');
    expect(order).toEqual(['cause', 'machine']);
  });
});
