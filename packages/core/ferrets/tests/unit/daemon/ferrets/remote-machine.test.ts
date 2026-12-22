import { describe, expect, test } from 'bun:test';
import { ownerStanding } from '@ferretry/core-gate/contract/testing';
import { ApiError } from '@ferretry/kernel/contract';
import { mintLinkedAuthority } from '../../../../daemon/lib/ferrets/linked-authority.ts';
import { PERSON_ORIGIN, type FerretRecord } from '../../../../contract/index.ts';
import { type BoundRemote, REMOTE_RESUME_REFUSAL } from '../../../../daemon/lib/remote/machine-acts.ts';
import type { RemoteOutcome } from '../../../../daemon/lib/remote/index.ts';
import { fixture } from '../../../support/daemon/last-snapshot-stop-fixture.ts';

const AUTHORITY = mintLinkedAuthority(ownerStanding('ui'));
/** What the route admits a person's start with. */
const admitted = () => (AUTHORITY === undefined ? {} : { linked: AUTHORITY });

/** A ferret recorded as living on machine `h1`, idle, with a remote that answers `outcome` and says what it was asked. */
function onMachine(outcome: RemoteOutcome | undefined) {
  const f = fixture();
  const asked: string[] = [];
  const base = f.registry.get(f.id) as FerretRecord;
  const { folder: _folder, ...rest } = base;
  f.registry.put({ ...rest, machine: 'h1', machineFolder: 'work', state: 'idle' });
  if (outcome !== undefined)
    f.service.bindRemote(
      () =>
        ({
          end: async (record: FerretRecord, how: string) => {
            asked.push(`stop ${record.id} ${how}`);
            return outcome;
          },
        }) as unknown as BoundRemote,
    );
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

describe('a stop that was not answered in time', () => {
  test('says it may still happen there, and leaves the ferret as it was', async () => {
    const f = onMachine({ outcome: 'late' });
    const error = (await f.service.stop(f.id, 'now').catch((caught: unknown) => caught)) as ApiError;
    expect(error.status).toBe(503);
    expect(error.message).toBe('that machine did not answer in time; it may still stop it, so look again');
    expect(f.registry.get(f.id)?.state).toBe('idle');
  });
});

describe('resume of a ferret on another machine', () => {
  test('is refused in words: nothing is asked of its machine and no local pane is touched', async () => {
    const f = onMachine({ outcome: 'done' });
    const result = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    expect(result).toEqual({ ok: false, error: { code: 'refused', reason: REMOTE_RESUME_REFUSAL } });
    expect(f.asked).toEqual([]);
    expect(f.events).toEqual([]);
    expect(f.registry.get(f.id)?.state).toBe('idle');
  });
});

describe('start on another machine', () => {
  test('goes to the linked machine acts with the request and who asked, and nothing starts here', async () => {
    const f = fixture();
    const seen: unknown[] = [];
    f.service.bindRemote(
      () =>
        ({
          start: async (...args: unknown[]) => {
            seen.push(args);
            return { ok: true, value: f.id };
          },
        }) as unknown as BoundRemote,
    );
    const request = { folder: 'work', by: 'owner', machine: 'h1' } as const;
    expect(await f.service.start(request, PERSON_ORIGIN, admitted())).toEqual({ ok: true, value: f.id });
    expect(seen).toEqual([[request, PERSON_ORIGIN]]);
    expect(f.events).toEqual([]);
  });

  test('a daemon with no remote ferrets says so, and starts nothing on this machine instead', async () => {
    const f = fixture();
    const error = await f.service
      .start({ folder: 'work', by: 'owner', machine: 'h1' }, PERSON_ORIGIN, admitted())
      .catch((caught: unknown) => caught);
    expect((error as ApiError).code).toBe('plugin_unavailable');
    expect(f.events).toEqual([]);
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
    f.service.bindRemote(
      () =>
        ({
          end: async () => {
            order.push('machine');
            return { outcome: 'done' };
          },
        }) as unknown as BoundRemote,
    );
    await f.service.stop(f.id, 'now', 'because');
    expect(order).toEqual(['cause', 'machine']);
  });
});
