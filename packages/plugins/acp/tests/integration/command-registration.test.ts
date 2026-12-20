import { afterEach, expect, test } from 'bun:test';
import type { RunSpec } from '@ferretry/core-ferrets/contract';
import { emptyChildEnvironment, fenced, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { ok } from '@ferretry/std';
import { launchRegistration } from '../../daemon/lib/registered-launch.ts';
import { FERRET, type World, world } from '../support/world.ts';

const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await w.runner.shutdown();
    await w.done();
  }
});
const resolved = [
  process.execPath,
  new URL('../fixtures/fake-acp-agent.ts', import.meta.url).pathname,
  '--registry',
] as [string, ...string[]];
function registered(input: RunSpec) {
  const registration = launchRegistration(
    { harness: 'acp:example', ferret: input.ferret, home: fenced(`/private/${input.ferret}`), folder: input.cwd },
    resolved,
    input.env,
  );
  const spec = { ...input, harness: 'acp:example', command: [registration.program, ...registration.args] };
  return { registration, spec };
}

test('two ferrets concurrently launch the same entry without spending each other’s descriptor', async () => {
  const w = await world();
  worlds.push(w);
  const all = await Promise.all(
    [FERRET, ferretId('f-acp-other')].map(async ferret => registered(await w.spec({}, {}, undefined, ferret))),
  );
  for (const row of all) w.runner.registerLaunch(row.registration, () => true);
  const results = await Promise.all(all.map(row => w.runner.start(row.spec)));
  expect(results.map(result => result.ok)).toEqual([true, true]);
  expect(w.started()).toHaveLength(2);
});

test.each(['start', 'resume'] as const)(
  'a complete descriptor rejects missing/changed/extra environment and a changed folder at %s',
  async method => {
    const w = await world();
    worlds.push(w);
    const { registration, spec } = registered(await w.spec());
    w.runner.registerLaunch(registration, () => true);
    for (const change of [
      { command: ['env', ...resolved] },
      { command: ['env', 'HOME=/changed', ...registration.args.slice(1)] },
      { command: ['env', 'EXTRA=value', ...registration.args] },
      { cwd: fenced('/changed') },
      { env: emptyChildEnvironment() },
      { env: undefined },
    ]) {
      const changed = { ...spec, ...change } as RunSpec;
      const result = method === 'start' ? await w.runner.start(changed) : await w.runner.resume(changed, 'sess-1');
      expect(result.ok).toBe(false);
      expect(w.started()).toHaveLength(0);
    }
    const running = method === 'start' ? await w.runner.start(spec) : await w.runner.resume(spec, 'sess-1');
    expect(running.ok).toBe(true);
    if (running.ok) await w.runner.stop(running.value.handle, 'now');
    // The same fully matching descriptor was already spent; a second use cannot spawn.
    expect((await w.runner.start(spec)).ok).toBe(false);
    expect(w.started()).toHaveLength(1);
  },
);

test.each(['start', 'resume'] as const)('placement must preserve the complete approved command at %s', async method => {
  for (const change of [
    (command: readonly string[]) => ['env', ...command.slice(2)],
    (command: readonly string[]) => [...command.slice(0, -1)],
    (command: readonly string[]) => [...command, '--extra'],
    (command: readonly string[]) => [command[0]!, 'HOME=/changed', ...command.slice(2)],
    (command: readonly string[]) => [command[0]!, 'EXTRA=value', ...command.slice(1)],
    (command: readonly string[]) => [...command.slice(0, -2), '/other-agent', '--registry'],
  ]) {
    const w = await world(undefined, [], async (_ferret, command) => ok(change(command)));
    worlds.push(w);
    const { registration, spec } = registered(await w.spec());
    w.runner.registerLaunch(registration, () => true);
    const result = method === 'start' ? await w.runner.start(spec) : await w.runner.resume(spec, 'sess-1');
    expect(result.ok).toBe(false);
    expect(w.started()).toHaveLength(0);
  }
});

test.each(['start', 'resume'] as const)(
  'placement may prepend a trusted wrapper to the exact approved command at %s',
  async method => {
    const w = await world(undefined, [], async (_ferret, command) => ok(['env', ...command]));
    worlds.push(w);
    const { registration, spec } = registered(await w.spec());
    w.runner.registerLaunch(registration, () => true);
    const result = method === 'start' ? await w.runner.start(spec) : await w.runner.resume(spec, 'sess-1');
    expect(result.ok).toBe(true);
    expect(w.started()).toEqual([['env', ...spec.command].join(' ')]);
  },
);

test.each(['start', 'resume'] as const)(
  'approval revocation during placement refuses %s just before spawn',
  async method => {
    let approved = true;
    const w = await world(undefined, [], async (_ferret, command) => {
      approved = false;
      return ok(command);
    });
    worlds.push(w);
    const { registration, spec } = registered(await w.spec());
    w.runner.registerLaunch(registration, () => approved);
    const result = method === 'start' ? await w.runner.start(spec) : await w.runner.resume(spec, 'sess-1');
    expect(result.ok).toBe(false);
    expect(w.started()).toHaveLength(0);
  },
);

test('replacement while approval is awaiting refuses the old launch and retains the new descriptor', async () => {
  const w = await world();
  worlds.push(w);
  const { registration, spec } = registered(await w.spec());
  let entered!: () => void;
  let release!: (value: boolean) => void;
  const waiting = new Promise<void>(resolve => {
    entered = resolve;
  });
  const approval = new Promise<boolean>(resolve => {
    release = resolve;
  });
  w.runner.registerLaunch(registration, () => {
    entered();
    return approval;
  });
  const first = w.runner.start(spec);
  await waiting;
  expect((await w.runner.start(spec)).ok).toBe(false);
  w.runner.registerLaunch(registration, () => true);
  release(true);
  expect((await first).ok).toBe(false);
  expect(w.started()).toHaveLength(0);
  expect((await w.runner.start(spec)).ok).toBe(true);
  expect(w.started()).toHaveLength(1);
});

test('the whole descriptor is compared again after an asynchronous approval check', async () => {
  const w = await world();
  worlds.push(w);
  const { registration, spec } = registered(await w.spec());
  let entered!: () => void;
  let release!: (value: boolean) => void;
  const waiting = new Promise<void>(resolve => {
    entered = resolve;
  });
  const approval = new Promise<boolean>(resolve => {
    release = resolve;
  });
  w.runner.registerLaunch(registration, () => {
    entered();
    return approval;
  });
  const started = w.runner.start(spec);
  await waiting;
  spec.command[1] = 'HOME=/changed-after-check';
  release(true);
  expect((await started).ok).toBe(false);
  expect(w.started()).toHaveLength(0);
});

test('a failing approval read never spawns an agent', async () => {
  const w = await world();
  worlds.push(w);
  const { registration, spec } = registered(await w.spec());
  w.runner.registerLaunch(registration, () => {
    throw new Error('unavailable');
  });
  expect((await w.runner.start(spec)).ok).toBe(false);
  expect(w.started()).toHaveLength(0);
});
