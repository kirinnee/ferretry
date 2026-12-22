import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { FerretId, Runner, RunnerHandle } from '../../../../contract/index.ts';
import { ferretId } from '../../../../contract/testing/index.ts';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import { paneLook, type PaneLookHost } from '../../../../daemon/lib/ferrets/launch-pane-look.ts';
import { additivesFixture } from './additives-fixture.ts';

/**
 * A ferret whose stop FINISHED (the record is `stopped`, its pane handle dropped) while its pane is still alive: the
 * record keeps nothing, so the caller names the launch it saw. The look is READ-ONLY: every test also proves nothing was stopped.
 */
function lookFixture() {
  const f = additivesFixture();
  const handle: RunnerHandle = f.runner.adoptable(f.id);
  const record = f.registry.get(f.id);
  if (record === undefined) throw new Error('the fixture ferret is missing');
  const { handle: _kept, ...stopped } = record;
  f.registry.put({ ...stopped, state: 'stopped' });
  const host = (over: Partial<PaneLookHost> = {}): PaneLookHost => ({
    get: id => f.service.get(id),
    runner: () => f.runner as Runner,
    withinDeadline: async (answer, late) =>
      await Promise.race([answer, new Promise<typeof late>(resolve => setTimeout(() => resolve(late), 20))]),
    ...over,
  });
  return { f, handle, host };
}

/** A runner that records every call and answers `alive` / `gone` as told; its `stop` must never be called. */
function spyRunner(answers: { alive: boolean | 'throw'; gone?: boolean | 'throw' | 'absent' }) {
  const calls: string[] = [];
  const runner = {
    key: 'tmux',
    alive: async () => {
      calls.push('alive');
      if (answers.alive === 'throw') throw new Error('tmux unreadable');
      return answers.alive;
    },
    stop: async () => {
      calls.push('stop');
    },
    ...(answers.gone === 'absent' || answers.gone === undefined
      ? {}
      : {
          gone: async () => {
            calls.push('gone');
            if (answers.gone === 'throw') throw new Error('tmux refused');
            return answers.gone;
          },
        }),
  } as unknown as Runner;
  return { calls, runner };
}

test('a pane that is alive for this ferret answers alive, and nothing is stopped', async () => {
  const { f, handle, host } = lookFixture();
  expect(await paneLook(host(), f.id, handle)).toBe('alive');
  expect(await f.runner.alive(handle)).toBe(true);
  expect(f.registry.get(f.id)?.state).toBe('stopped');
});

test('a pane that is gone and PROVEN gone answers gone', async () => {
  const { f, handle, host } = lookFixture();
  await f.runner.stop(handle, 'now');
  expect(await paneLook(host(), f.id, handle)).toBe('gone');
});

test('a pane id another ferret now holds is not alive for this ferret, and is left running', async () => {
  const { f, handle, host } = lookFixture();
  await f.runner.stop(handle, 'now');
  const other = f.runner.adoptable(ferretId('oak') as FerretId);
  expect(await paneLook(host(), f.id, other)).toBe('gone');
  expect(await f.runner.alive(other)).toBe(true);
});

test('a pane that is not alive and not PROVEN gone is unknown, never gone', async () => {
  const { f, handle, host } = lookFixture();
  f.runner.goneAnswer = false;
  expect(await paneLook(host(), f.id, handle)).toBe('alive');
  const other = f.runner.adoptable(ferretId('oak') as FerretId);
  expect(await paneLook(host(), f.id, other)).toBe('unknown');
  f.runner.goneAnswer = 'throw';
  expect(await paneLook(host(), f.id, other)).toBe('unknown');
  const unprovable = spyRunner({ alive: false, gone: 'absent' });
  expect(await paneLook(host({ runner: () => unprovable.runner }), f.id, handle)).toBe('unknown');
  expect(unprovable.calls).toEqual(['alive']);
});

test('an UNAVAILABLE runner is unknown, not gone', async () => {
  const { f, handle, host } = lookFixture();
  expect(await paneLook(host({ runner: () => undefined }), f.id, handle)).toBe('unknown');
  expect(await f.runner.alive(handle)).toBe(true);
});

test('a ferret that is unknown, or live again (a new life), is unknown and nothing is read', async () => {
  const { f, handle, host } = lookFixture();
  const runner = spyRunner({ alive: true });
  expect(await paneLook(host({ get: async () => undefined, runner: () => runner.runner }), f.id, handle)).toBe(
    'unknown',
  );
  const record = f.registry.get(f.id);
  if (record === undefined) throw new Error('missing');
  f.registry.put({ ...record, state: 'working' });
  expect(await paneLook(host({ runner: () => runner.runner }), f.id, handle)).toBe('unknown');
  expect(runner.calls).toEqual([]);
});

test('an unreadable tmux, a nonzero result, a throw or a late answer is unknown', async () => {
  const { f, handle, host } = lookFixture();
  const throwing = spyRunner({ alive: 'throw' });
  expect(await paneLook(host({ runner: () => throwing.runner }), f.id, handle)).toBe('unknown');
  const refusing = spyRunner({ alive: false, gone: 'throw' });
  expect(await paneLook(host({ runner: () => refusing.runner }), f.id, handle)).toBe('unknown');
  const unprovedGone = spyRunner({ alive: false, gone: false });
  expect(await paneLook(host({ runner: () => unprovedGone.runner }), f.id, handle)).toBe('unknown');
  const slow = { key: 'tmux', alive: async () => await new Promise<boolean>(() => undefined) } as unknown as Runner;
  expect(await paneLook(host({ runner: () => slow }), f.id, handle)).toBe('unknown');
  expect(
    await paneLook(host({ get: async () => Promise.reject(new Error('registry unreadable')) }), f.id, handle),
  ).toBe('unknown');
  for (const run of [throwing, refusing, unprovedGone]) expect(run.calls).not.toContain('stop');
});

test('through the port, only the Warden may look, and a bad launch is refused', async () => {
  const { f, handle } = lookFixture();
  await expect(ferretsPort(f.service, 'board').paneLook(f.id, handle)).rejects.toMatchObject({ status: 403 });
  const port = ferretsPort(f.service, 'warden');
  for (const launch of ['', 7])
    await expect(
      (port.paneLook as unknown as (...args: unknown[]) => Promise<unknown>)(f.id, launch),
    ).rejects.toBeInstanceOf(ApiError);
  expect(await port.paneLook(f.id, handle)).toBe('alive');
  expect(await f.runner.alive(handle)).toBe(true);
});

test('a read NEVER reaps: a runner that is not tmux answers unknown and none of its members is called', async () => {
  const { f, handle, host } = lookFixture();
  for (const key of ['acp', 'docker']) {
    const calls: string[] = [];
    const member = (name: string) => async () => {
      calls.push(name);
      return true;
    };
    const runner = { key, alive: member('alive'), gone: member('gone'), stop: member('stop') } as unknown as Runner;
    expect(await paneLook(host({ runner: () => runner }), f.id, handle)).toBe('unknown');
    expect(calls).toEqual([]);
  }
});
