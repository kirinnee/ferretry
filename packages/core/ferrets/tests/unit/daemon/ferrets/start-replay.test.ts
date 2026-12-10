import { expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import {
  FerretFiles,
  type FerretId,
  type FerretRecord,
  FerretsPort,
  Harnesses,
  PERSON_ORIGIN,
  Runners,
  type StartRequest,
} from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner, T0 } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';

/**
 * A start with a request id, through REAL Ferrets and a REAL worker thread (the reservations database), over a fake
 * runner: the in-process port is guarded by the same reservation and lock as the HTTP route, and a daemon that died
 * after the pane existed but before its handle reached `ferret.json` starts ONE ferret when the start is replayed.
 */

const D1 = 'a'.repeat(64);
const D2 = 'b'.repeat(64);
const REQUEST: StartRequest = { folder: '/work/loop', prompt: 'review the PR', by: 'board' };

const needer = implementDaemon(
  definePlugin({
    id: 'board',
    title: 'board',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    needs: { ferrets: FerretsPort },
  }),
  { build: () => ({}) },
);

async function boot(runner: FakeRunner) {
  const harnessPlugin = implementDaemon(
    definePlugin({
      id: 'claude-code',
      title: 'Claude Code (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
    }),
    { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
  );
  const runnerPlugin = implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Terminals (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );
  return await testHost({
    everyDirectory: true,
    plugins: [ferrets, harnessPlugin, runnerPlugin, needer],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
}

test('F0 one request id started twice at the same moment, in process, is ONE ferret', async () => {
  const runner = new FakeRunner();
  const host = await boot(runner);
  const board = host.provided(FerretsPort, 'board');

  const [a, b] = await Promise.all([
    board.start(REQUEST, PERSON_ORIGIN, { requestId: 'loop-1:r1' }),
    board.start(REQUEST, PERSON_ORIGIN, { requestId: 'loop-1:r1' }),
  ]);

  expect(a.ok && b.ok && a.value === b.value).toBe(true);
  expect(runner.starts).toBe(1);
  await host.stop();
});

test('F0 reserve answers the same ferret for the same id and digest, digest-mismatch for another, and the start takes that id', async () => {
  const runner = new FakeRunner();
  const host = await boot(runner);
  const board = host.provided(FerretsPort, 'board');

  const first = await board.reserve('loop-2:r1', D1);
  const again = await board.reserve('loop-2:r1', D1);
  const other = await board.reserve('loop-2:r1', D2);
  const started = await board.start(REQUEST, PERSON_ORIGIN, { requestId: 'loop-2:r1' });

  expect(first.ok && again.ok && first.value === again.value).toBe(true);
  expect(!other.ok && other.error.code).toBe('digest-mismatch');
  expect(first.ok && started.ok && started.value === first.value).toBe(true);
  expect(runner.starts).toBe(1);
  await host.stop();
});

test('F0 kill -9 after the pane exists but before its handle is in ferret.json: the replayed start attaches to that pane, ONE ferret', async () => {
  const runner = new FakeRunner();
  const first = await boot(runner);
  const reserved = await first.provided(FerretsPort, 'board').reserve('loop-3:r1', D1);
  if (!reserved.ok) throw new Error('reserve failed');
  const ferret = reserved.value;
  // What the dead daemon left: the record `starting` with no handle (written before the launch), and the pane, live.
  const record: FerretRecord = {
    format: 1,
    id: ferret,
    name: 'loop-run',
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    folder: '/work/loop',
    state: 'starting',
    createdAt: T0,
    stateAt: T0,
  };
  first.state('ferrets').plant(FerretFiles, JSON.stringify(record), ferret);
  const pane = runner.adoptable(ferret);

  const host = await first.restart();
  const replay = await host.provided(FerretsPort, 'board').start(REQUEST, PERSON_ORIGIN, { requestId: 'loop-3:r1' });

  expect(replay.ok && replay.value).toBe(ferret);
  expect(runner.starts).toBe(0);
  expect(await host.provided(FerretsPort, 'board').get(ferret)).toMatchObject({ id: ferret, state: 'working' });
  expect(await host.provided(FerretsPort, 'board').list()).toHaveLength(1);
  expect(pane).toBeDefined();
  await host.stop();
});

/** A runner whose `start` really creates the pane and then never answers: the daemon dies with the pane up and no handle kept. */
class HangsAfterPane extends FakeRunner {
  hangs = true;
  override async start(spec: Parameters<FakeRunner['start']>[0]) {
    const started = await super.start(spec);
    if (this.hangs) await new Promise<never>(() => undefined);
    return started;
  }
}

const until = async (done: () => boolean): Promise<void> => {
  for (let waited = 0; !done() && waited < 5_000; waited += 20) await new Promise(resolve => setTimeout(resolve, 20));
};

test('F0 a REAL start that created its pane and never answered, then a restart: the replay attaches, ONE ferret', async () => {
  const runner = new HangsAfterPane();
  const first = await boot(runner);
  const lost = first.provided(FerretsPort, 'board').start(REQUEST, PERSON_ORIGIN, { requestId: 'loop-4:r1' });
  void lost.catch(() => undefined);
  await until(() => runner.starts > 0);
  expect(runner.starts).toBe(1);
  const listed = await first.provided(FerretsPort, 'board').list();
  expect(listed).toHaveLength(1);
  const ferret = listed[0]?.id as FerretId;

  runner.hangs = false;
  const host = await first.restart();
  const board = host.provided(FerretsPort, 'board');
  const replay = await board.start(REQUEST, PERSON_ORIGIN, { requestId: 'loop-4:r1' });

  expect(replay.ok && replay.value).toBe(ferret);
  expect(runner.starts).toBe(1);
  expect(await board.list()).toHaveLength(1);
  expect(await board.get(ferret)).toMatchObject({ state: 'working' });
  await host.stop();
});

test('F0 a replayed start of a NAMED ferret whose pane never came up starts it under its own name, not "held by itself"', async () => {
  const runner = new FakeRunner();
  const first = await boot(runner);
  const named: StartRequest = { ...REQUEST, name: 'loop-runner' };
  // A first start that finished, so the daemon has a credential file (a replay that launches issues a token).
  await first.provided(FerretsPort, 'board').start(REQUEST, PERSON_ORIGIN, { requestId: 'loop-5:warm' });
  const warmStarts = runner.starts;
  const reserved = await first.provided(FerretsPort, 'board').reserve('loop-5:r1', D1);
  if (!reserved.ok) throw new Error('reserve failed');
  const ferret = reserved.value;
  const record: FerretRecord = {
    format: 1,
    id: ferret,
    name: 'loop-runner',
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    folder: '/work/loop',
    state: 'starting',
    createdAt: T0,
    stateAt: T0,
  };
  first.state('ferrets').plant(FerretFiles, JSON.stringify(record), ferret);

  const host = await first.restart();
  const replay = await host.provided(FerretsPort, 'board').start(named, PERSON_ORIGIN, { requestId: 'loop-5:r1' });

  expect(replay.ok && replay.value).toBe(ferret);
  expect(runner.starts).toBe(warmStarts + 1);
  await host.stop();
});

test('F0 the same request id with another body, asked without a digest, is refused and starts nothing', async () => {
  const runner = new FakeRunner();
  const host = await boot(runner);
  const board = host.provided(FerretsPort, 'board');
  await board.start(REQUEST, PERSON_ORIGIN, { requestId: 'loop-6:r1' });

  const other = await board.start({ ...REQUEST, prompt: 'review another PR' }, PERSON_ORIGIN, {
    requestId: 'loop-6:r1',
  });

  expect(!other.ok && other.error.code).toBe('refused');
  expect(runner.starts).toBe(1);
  await host.stop();
});

test('F0 the daily sweep of the reservations runs on the worker', async () => {
  const host = await boot(new FakeRunner());
  await host.provided(FerretsPort, 'board').reserve('loop-7:r1', D1);

  await host.runJob('reservations-sweep');

  expect(host.jobIds()).toContain('reservations-sweep');
  await host.stop();
});
