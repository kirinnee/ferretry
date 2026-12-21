import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { FerretId, Runner, RunnerHandle } from '../../../../contract/index.ts';
import { ferretId } from '../../../../contract/testing/index.ts';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import { endSurvivor, type SurvivorStopHost } from '../../../../daemon/lib/ferrets/survivor-stop.ts';
import { additivesFixture } from './additives-fixture.ts';

/**
 * A ferret whose stop FINISHED (the record is `stopped`, its pane handle dropped) while its pane is still alive: the
 * record keeps nothing, so the caller names the launch it saw.
 */
function survivorFixture() {
  const f = additivesFixture();
  const handle: RunnerHandle = f.runner.adoptable(f.id);
  const record = f.registry.get(f.id);
  if (record === undefined) throw new Error('the fixture ferret is missing');
  const { handle: _kept, ...stopped } = record;
  f.registry.put({ ...stopped, state: 'stopped' });
  const journal: { type: string; data: Readonly<Record<string, unknown>> }[] = [];
  const host = (over: Partial<SurvivorStopHost> = {}): SurvivorStopHost => ({
    exclusive: (id, work) => f.service.exclusive(id, work),
    get: id => f.service.get(id),
    runner: () => f.runner as Runner,
    withinDeadline: async (answer, late) =>
      await Promise.race([answer, new Promise<typeof late>(resolve => setTimeout(() => resolve(late), 20))]),
    history: async (_id, type, data) => void journal.push({ type, data }),
    ...over,
  });
  return { f, handle, host, journal };
}

test('a pane a finished stop left alive is stopped, once confirmed, and journalled', async () => {
  const { f, handle, host, journal } = survivorFixture();
  let asked = 0;

  const outcome = await endSurvivor(host(), f.id, handle, 'why', async () => {
    asked += 1;
    return true;
  });

  expect(outcome).toBe('stopped');
  expect(asked).toBe(1);
  expect(await f.runner.alive(handle)).toBe(false);
  expect(f.registry.get(f.id)?.state).toBe('stopped');
  expect(journal).toEqual([{ type: 'session.survivor_stopped', data: { reason: 'why' } }]);
});

test('with no confirm the proved survivor is stopped', async () => {
  const { f, handle, host } = survivorFixture();
  expect(await endSurvivor(host(), f.id, handle, 'why')).toBe('stopped');
  expect(await f.runner.alive(handle)).toBe(false);
});

test('a pane that is not alive answers gone and never asks confirm', async () => {
  const { f, handle, host } = survivorFixture();
  await f.runner.stop(handle, 'now');
  const outcome = await endSurvivor(host(), f.id, handle, 'why', async () => {
    throw new Error('must not be asked');
  });
  expect(outcome).toBe('gone');
});

test('a pane id another ferret now holds is gone for this ferret and is left running', async () => {
  const { f, handle, host } = survivorFixture();
  // This ferret's own pane is gone (its session is proven absent); the id now names another ferret's live pane.
  await f.runner.stop(handle, 'now');
  const other = f.runner.adoptable(ferretId('oak') as FerretId);
  const outcome = await endSurvivor(host(), f.id, other, 'why', async () => {
    throw new Error('must not be asked');
  });
  expect(outcome).toBe('gone');
  expect(await f.runner.alive(other)).toBe(true);
});

test('a ferret that is gone, or that no runner serves, answers gone', async () => {
  const { f, handle, host } = survivorFixture();
  expect(await endSurvivor(host({ get: async () => undefined }), f.id, handle, 'why')).toBe('gone');
  expect(await endSurvivor(host({ runner: () => undefined }), f.id, handle, 'why')).toBe('gone');
  expect(await f.runner.alive(handle)).toBe(true);
});

test('a ferret that is live again is a new life: nothing is touched', async () => {
  const { f, handle, host } = survivorFixture();
  const record = f.registry.get(f.id);
  if (record === undefined) throw new Error('missing');
  f.registry.put({ ...record, state: 'working' });
  expect(await endSurvivor(host(), f.id, handle, 'why')).toBe('moved');
  expect(await f.runner.alive(handle)).toBe(true);
});

test.each([
  ['no', async () => false],
  ['a throw', async () => Promise.reject(new Error('boom'))],
  ['too slow', async () => await new Promise<boolean>(() => undefined)],
  ['a non-boolean', async () => 'yes' as unknown as boolean],
])('confirm answering %s leaves the pane running', async (_name, confirm) => {
  const { f, handle, host, journal } = survivorFixture();
  expect(await endSurvivor(host(), f.id, handle, 'why', confirm)).toBe('declined');
  expect(await f.runner.alive(handle)).toBe(true);
  expect(journal).toEqual([]);
});

test('a pane that will not die answers survived, and a runner that cannot say reads as survived', async () => {
  const { f, handle, host, journal } = survivorFixture();
  const stubborn = {
    alive: async () => true,
    stop: async () => undefined,
  } as unknown as Runner;
  expect(await endSurvivor(host({ runner: () => stubborn }), f.id, handle, 'why')).toBe('survived');
  const flaky = {
    alive: (() => {
      let calls = 0;
      return async () => {
        calls += 1;
        if (calls === 1) return true;
        throw new Error('tmux went away');
      };
    })(),
    stop: async () => undefined,
  } as unknown as Runner;
  expect(await endSurvivor(host({ runner: () => flaky }), f.id, handle, 'why')).toBe('survived');
  expect(journal.map(entry => entry.type)).toEqual(['session.survivor_survived', 'session.survivor_survived']);
});

test('a journal that cannot be written never fails the stop', async () => {
  const { f, handle, host } = survivorFixture();
  const outcome = await endSurvivor(
    host({ history: async () => Promise.reject(new Error('disk full')) }),
    f.id,
    handle,
    'why',
  );
  expect(outcome).toBe('stopped');
});

test('a runner that cannot say whether the pane is alive rejects and touches nothing', async () => {
  const { f, handle, host } = survivorFixture();
  const broken = {
    alive: async () => Promise.reject(new Error('tmux unreadable')),
    stop: async () => {
      throw new Error('must not be asked');
    },
  } as unknown as Runner;
  await expect(endSurvivor(host({ runner: () => broken }), f.id, handle, 'why')).rejects.toThrow('tmux unreadable');
});

test('through the port, only the Warden ends a survivor, and a bad launch or confirm is refused', async () => {
  const { f, handle } = survivorFixture();
  await expect(ferretsPort(f.service, 'board').endSurvivor(f.id, handle, 'why')).rejects.toMatchObject({
    status: 403,
  });
  expect(await f.runner.alive(handle)).toBe(true);
  const port = ferretsPort(f.service, 'warden');
  for (const [launch, confirm] of [
    ['', undefined],
    [7, undefined],
    [handle, 'yes'],
  ] as const)
    await expect(
      (port.endSurvivor as unknown as (...args: unknown[]) => Promise<unknown>)(f.id, launch, 'why', confirm),
    ).rejects.toBeInstanceOf(ApiError);
  expect(await f.runner.alive(handle)).toBe(true);
  expect(await port.endSurvivor(f.id, handle, 'why', async () => true)).toBe('stopped');
  expect(await f.runner.alive(handle)).toBe(false);
});

test('a pane that is not alive and not PROVEN gone is unknown: nothing is asked and nothing touched', async () => {
  const { f, handle, host, journal } = survivorFixture();
  const other = f.runner.adoptable(ferretId('oak') as FerretId);
  f.runner.goneAnswer = false;
  const confirm = async (): Promise<boolean> => {
    throw new Error('must not be asked');
  };
  expect(await endSurvivor(host(), f.id, other, 'why', confirm)).toBe('unknown');
  f.runner.goneAnswer = 'throw';
  expect(await endSurvivor(host(), f.id, other, 'why', confirm)).toBe('unknown');
  const unprovable = { alive: async () => false } as unknown as Runner;
  expect(await endSurvivor(host({ runner: () => unprovable }), f.id, handle, 'why', confirm)).toBe('unknown');
  expect(await f.runner.alive(other)).toBe(true);
  expect(journal).toEqual([]);
});

test('the last look travels into the runner, after confirm, and a yes lets the pane be stopped', async () => {
  const { f, handle, host } = survivorFixture();
  const order: string[] = [];
  const outcome = await endSurvivor(
    host(),
    f.id,
    handle,
    'why',
    async () => {
      order.push('confirm');
      return true;
    },
    async () => {
      order.push('last look');
      // The pane is still there when the runner asks: it is the last thing before the kill.
      order.push((await f.runner.alive(handle, f.id)) ? 'alive' : 'gone');
      return true;
    },
  );
  expect(outcome).toBe('stopped');
  expect(order).toEqual(['confirm', 'last look', 'alive']);
  expect(await f.runner.alive(handle)).toBe(false);
});

test.each([
  ['no', async () => false],
  ['a throw', async () => Promise.reject(new Error('boom'))],
  ['too slow', async () => await new Promise<boolean>(() => undefined)],
  ['a non-boolean', async () => 'yes' as unknown as boolean],
])('a last look answering %s kills nothing, journals nothing and answers declined', async (_name, lastLook) => {
  const { f, handle, host, journal } = survivorFixture();
  expect(await endSurvivor(host(), f.id, handle, 'why', async () => true, lastLook)).toBe('declined');
  expect(await f.runner.alive(handle)).toBe(true);
  expect(journal).toEqual([]);
});

test('a stop that fails for any other reason than its last look still rejects', async () => {
  const { f, handle, host } = survivorFixture();
  const refusing = {
    alive: async () => true,
    stop: async () => Promise.reject(new Error('could not stop the session')),
  } as unknown as Runner;
  await expect(
    endSurvivor(host({ runner: () => refusing }), f.id, handle, 'why', undefined, async () => true),
  ).rejects.toThrow('could not stop the session');
});

test('through the port, the last look reaches the runner, and one that is not a function is refused', async () => {
  const { f, handle } = survivorFixture();
  const port = ferretsPort(f.service, 'warden');
  await expect(
    (port.endSurvivor as unknown as (...args: unknown[]) => Promise<unknown>)(f.id, handle, 'why', undefined, 'yes'),
  ).rejects.toBeInstanceOf(ApiError);
  expect(
    await port.endSurvivor(
      f.id,
      handle,
      'why',
      async () => true,
      async () => false,
    ),
  ).toBe('declined');
  expect(await f.runner.alive(handle)).toBe(true);
  expect(
    await port.endSurvivor(
      f.id,
      handle,
      'why',
      async () => true,
      async () => true,
    ),
  ).toBe('stopped');
  expect(await f.runner.alive(handle)).toBe(false);
});
