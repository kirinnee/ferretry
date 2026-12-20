import { afterEach, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { ok } from '@ferretry/std';
import { FERRET, type World, world } from '../support/world.ts';

const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await w.runner.shutdown();
    await w.done();
  }
});
const command = [
  process.execPath,
  new URL('../fixtures/fake-acp-agent.ts', import.meta.url).pathname,
  '--registry',
] as [string, ...string[]];

test('two ferrets concurrently launch the same entry without spending each other’s command', async () => {
  const w = await world();
  worlds.push(w);
  const other = ferretId('f-acp-other');
  const specs = await Promise.all(
    [FERRET, other].map(async ferret => ({
      ...(await w.spec({}, {}, undefined, ferret)),
      harness: 'acp:example',
      command: ['env', ...command],
    })),
  );
  for (const ferret of [FERRET, other])
    w.runner.registerCommand({ harness: 'acp:example', ferret, command }, () => true);
  const results = await Promise.all(specs.map(spec => w.runner.start(spec)));
  expect(results.map(result => result.ok)).toEqual([true, true]);
  expect(w.started()).toHaveLength(2);
});

test.each(['start', 'resume'] as const)(
  'approval revocation during placement refuses %s just before spawn',
  async method => {
    let approved = true;
    const w = await world(undefined, [], async (_ferret, command) => {
      approved = false;
      return ok(command);
    });
    worlds.push(w);
    const spec = { ...(await w.spec()), harness: 'acp:example', command: ['env', ...command] };
    w.runner.registerCommand({ harness: 'acp:example', ferret: FERRET, command }, () => approved);
    const result = method === 'start' ? await w.runner.start(spec) : await w.runner.resume(spec, 'sess-1');
    expect(result.ok).toBe(false);
    expect(w.started()).toHaveLength(0);
  },
);

test('replacement while approval is awaiting refuses the old launch and retains the new registration', async () => {
  const w = await world();
  worlds.push(w);
  const spec = { ...(await w.spec()), harness: 'acp:example', command: ['env', ...command] };
  let entered!: () => void;
  let release!: (value: boolean) => void;
  const waiting = new Promise<void>(resolve => {
    entered = resolve;
  });
  const approval = new Promise<boolean>(resolve => {
    release = resolve;
  });
  w.runner.registerCommand({ harness: 'acp:example', ferret: FERRET, command }, () => {
    entered();
    return approval;
  });
  const first = w.runner.start(spec);
  await waiting;
  // A second start cannot race the same ferret while its first start is waiting.
  expect((await w.runner.start(spec)).ok).toBe(false);
  w.runner.registerCommand({ harness: 'acp:example', ferret: FERRET, command }, () => true);
  release(true);
  expect((await first).ok).toBe(false);
  expect(w.started()).toHaveLength(0);
  expect((await w.runner.start(spec)).ok).toBe(true);
  expect(w.started()).toHaveLength(1);
});

test('a failing approval read never spawns an agent', async () => {
  const w = await world();
  worlds.push(w);
  const spec = { ...(await w.spec()), harness: 'acp:example', command: ['env', ...command] };
  w.runner.registerCommand({ harness: 'acp:example', ferret: FERRET, command }, () => {
    throw new Error('unavailable');
  });
  expect((await w.runner.start(spec)).ok).toBe(false);
  expect(w.started()).toHaveLength(0);
});
