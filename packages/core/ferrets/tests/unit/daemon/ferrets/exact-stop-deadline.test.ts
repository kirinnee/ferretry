import { expect, test } from 'bun:test';
import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { ConsoleWatch } from '../../../../../../plugins/terminals/daemon/lib/session/console/console-watch.ts';
import { additivesFixture } from './additives-fixture.ts';

const DEADLINE = 5_000;
const settings = { model: 'model-x', effort: 'high', fast: false };
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
function world() {
  let now = 0;
  const watch = new ConsoleWatch(() => now);
  const w = additivesFixture({
    state: 'idle',
    session: {
      prepare: async () => {},
      stamp: async () => {},
      carry: async () => {},
      launchFacts: async () => settings,
      launchFast: async () => false,
    },
  });
  const handle = w.runner.adoptable(w.id);
  w.registry.put({ ...w.registry.get(w.id)!, handle, harnessConversation: 'existing' });
  w.registry.putDetails(w.id, { options: settings });
  return {
    ...w,
    watch,
    handle,
    expire: () => {
      now += DEADLINE;
    },
    resume: () =>
      w.service.resume(w.id, undefined, {
        origin: PERSON_ORIGIN,
        replaceLiveTerminal: true,
        require: { exactSettings: true, claimForStop: () => watch.claimForStop(w.id) },
      }),
  };
}

test('a discovery stalled past the deadline lets Console open the original, and no late stop or replacement runs', async () => {
  const w = world();
  const entered = deferred();
  const discovery = deferred();
  const harnessStop = w.harness.stop.bind(w.harness);
  w.harness.stop = async (...args) => {
    expect(args[2].key).toBe('tmux');
    expect(await args[2].alive(w.handle, w.id)).toBe(true);
    await harnessStop(...args);
  };
  const stop = w.runner.stop.bind(w.runner);
  w.runner.stop = async (...args) => {
    entered.resolve();
    await discovery.promise;
    await stop(...args);
  };
  const run = w.resume();
  await entered.promise;
  w.expire();
  let opened = false;
  await w.watch.use(w.id, async () => {
    opened = await w.runner.alive(w.handle, w.id);
  });
  expect(opened).toBe(true);
  discovery.resolve();
  expect((await run).ok).toBe(false);
  expect(await w.runner.alive(w.handle, w.id)).toBe(true);
  expect(w.runner.starts).toBe(0);
  expect(w.registry.get(w.id)?.state).toBe('idle');
});

test('replacement commit releases the Console before session.resumed history answers', async () => {
  const w = world();
  const entered = deferred();
  const history = deferred();
  w.ports.history = async (_id, type) => {
    if (type === 'session.resumed') {
      entered.resolve();
      await history.promise;
    }
  };
  const run = w.resume();
  await entered.promise;
  const current = w.registry.get(w.id)!;
  expect(current.handle).not.toBe(w.handle);
  await w.watch.use(w.id, async () => {
    expect(await w.runner.alive(current.handle as typeof w.handle, w.id)).toBe(true);
  });
  history.resolve();
  expect((await run).ok).toBe(true);
});

test('expiry between kill and replacement opens Console, refuses the late spawn and records a stopped cause', async () => {
  const w = world();
  const entered = deferred();
  const preparation = deferred();
  w.ports.session!.prepare = async () => {
    entered.resolve();
    await preparation.promise;
  };
  const run = w.resume();
  await entered.promise;
  expect(await w.runner.alive(w.handle, w.id)).toBe(false);
  w.expire();
  await w.watch.use(w.id, async () => {});
  preparation.resolve();
  expect((await run).ok).toBe(false);
  expect(w.runner.starts).toBe(0);
  expect(w.registry.get(w.id)).toMatchObject({
    state: 'stopped',
    cause: { kind: 'start_failed', explained: 'the pane stop claim expired before replacement' },
  });
});

test('a runner without pane-effect guard support refuses before any live pane is stopped', async () => {
  const w = world();
  Object.defineProperty(w.runner, 'supportsPaneGuard', { value: undefined });
  expect((await w.resume()).ok).toBe(false);
  expect(await w.runner.alive(w.handle, w.id)).toBe(true);
  expect(w.runner.starts).toBe(0);
});

test('expiry after stop completion records a stopped cause and launches no replacement', async () => {
  const w = world();
  const stop = w.harness.stop.bind(w.harness);
  w.harness.stop = async (...args) => {
    await stop(...args);
    w.expire();
  };
  expect((await w.resume()).ok).toBe(false);
  expect(w.runner.starts).toBe(0);
  expect(w.registry.get(w.id)).toMatchObject({ state: 'stopped', cause: { kind: 'start_failed' } });
});

test('a harness that stalls before asking the runner cannot spawn after expiry', async () => {
  const w = world();
  const entered = deferred();
  const preparation = deferred();
  const start = w.harness.resume.bind(w.harness);
  w.harness.resume = async (...args) => {
    entered.resolve();
    await preparation.promise;
    return await start(...args);
  };
  const run = w.resume();
  await entered.promise;
  w.expire();
  await w.watch.use(w.id, async () => {});
  preparation.resolve();
  expect((await run).ok).toBe(false);
  expect(w.runner.starts).toBe(0);
  expect(w.registry.get(w.id)).toMatchObject({ state: 'stopped', cause: { kind: 'start_failed' } });
});

test('a post-commit record failure cannot kill the replacement after its Console is allowed in', async () => {
  const w = world();
  const entered = deferred();
  const recordWrite = deferred();
  let replacement = w.handle;
  w.ports.save = async record => {
    if (record.state === 'working') {
      replacement = record.handle as typeof w.handle;
      entered.resolve();
      await recordWrite.promise;
      throw new Error('record write failed');
    }
  };
  const run = w.resume();
  await entered.promise;
  await w.watch.use(w.id, async () => {
    expect(await w.runner.alive(replacement, w.id)).toBe(true);
  });
  recordWrite.resolve();
  expect((await run).ok).toBe(false);
  expect(await w.runner.alive(replacement, w.id)).toBe(true);
  expect(w.registry.get(w.id)?.handle).toBe(replacement);
  expect(w.runner.starts).toBe(1);
});
