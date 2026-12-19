import { describe, expect, test } from 'bun:test';
import { GhApi, type EtagCache } from './adapters/api.ts';
import { GhAdapter } from './adapters/gh.ts';
import type { Runner } from './adapters/runner.ts';
import { formatManifest } from './lib/manifest.ts';
import { parseProbeResult, readProbe } from './lib/probe.ts';
import { Cutter } from './service.ts';
import { loadConfig, World } from './tests/world.ts';

function setup() {
  const w = new World();
  for (const n of [1, 2, 3, 4, 5]) w.ready(n, { waited: 100 - n });
  const ports = w.ports();
  const cfg = loadConfig();
  return { w, ports, cfg };
}

async function settle(w: World, cutter: Cutter, until: () => boolean) {
  for (let n = 0; n < 40 && !until(); n++) {
    w.advance(10);
    w.completeProbes();
    if (w.train?.ci === 'pending') w.finish();
    await cutter.tick();
  }
  expect(until()).toBe(true);
}

test('1: a second red after ejecting a culprit uses fresh base and prefix runs through the real label lookup', async () => {
  const { w, ports, cfg } = setup();
  const file = 'packages/plugins/shared/tests/unit/a.test.ts';
  for (const n of [2, 4]) {
    w.prs.get(n)!.plugins.push('packages/plugins/shared');
    w.prs.get(n)!.breaks = [file];
  }
  const runner: Runner = {
    async run(command, options) {
      const body = command.includes('GET')
        ? {
            workflow_runs: [...w.runs.values()]
              .reverse()
              .map(run => ({ id: run.id, display_title: `Train bisect ${run.tier} ${run.label} @ ${run.ref}` })),
          }
        : {
            workflow_run_id: await ports.gh.dispatchBisect(
              (() => {
                const input = JSON.parse(options?.input ?? '{}').inputs;
                return { ref: input.ref, files: input.files.split('\n'), tier: input.tier, label: input.label };
              })(),
            ),
          };
      return { status: 0, stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify(body)}`, stderr: '' };
    },
  };
  const clock = { now: () => 1000, sleep: async () => {} };
  const cache: EtagCache = { get: () => undefined, set: () => {} };
  const gh = new GhAdapter(cfg, new GhApi(cfg, runner, clock, cache), runner, clock);
  const cutter = new Cutter(cfg, { ...ports, gh: { ...ports.gh, dispatchBisect: gh.dispatchBisect.bind(gh) } });
  await cutter.tick();
  await settle(w, cutter, () => w.train?.ci === 'success');
  expect(w.train && w.membersOf(w.train)).toEqual([1, 3, 5]);
  const bases = [...w.runs.values()].filter(run => run.ref === w.baseSha);
  expect(bases).toHaveLength(2);
  expect(new Set(bases.map(run => run.label)).size).toBe(2);
  expect(w.prs.get(2)?.labels.has('train-ejected')).toBe(true);
  expect(w.prs.get(4)?.labels.has('train-ejected')).toBe(true);
});

describe('3: the bare base precedes scope attribution', () => {
  test('one apparent owner is not blamed for an already broken package', async () => {
    const { w, ports, cfg } = setup();
    const file = 'packages/plugins/p2/tests/unit/a.test.ts';
    w.prs.get(2)!.breaks = [file];
    w.baseBreaks.add(file);
    const cutter = new Cutter(cfg, ports);
    await cutter.tick();
    await settle(w, cutter, () => w.state.current?.phase === 'base-red');
    expect(w.prs.get(2)?.labels.has('train-ejected')).toBe(false);
    expect([...w.runs.values()]).toHaveLength(1);
  });

  test('an exhausted base probe with one apparent owner stays inconclusive', async () => {
    const { w, ports, cfg } = setup();
    w.prs.get(2)!.breaks = ['packages/plugins/p2/tests/unit/a.test.ts'];
    w.infraProbes = 100;
    const cutter = new Cutter(cfg, ports);
    await cutter.tick();
    await settle(w, cutter, () => w.state.current?.phase === 'inconclusive');
    expect(w.prs.get(2)?.labels.has('train-ejected')).toBe(false);
    expect(w.runs.size).toBe(cfg.onRed.probeAttempts);
  });
});

test('2: a stale failed attempt after requesting an infra rerun is not consumed a second time', async () => {
  const { w, ports, cfg } = setup();
  const cutter = new Cutter(cfg, ports);
  await cutter.tick();
  w.finishInfra();
  const stale = w.train!.failure;
  await cutter.tick();
  w.train!.ci = 'failure';
  w.train!.failure = stale;
  w.advance(10);
  await cutter.tick();
  expect(w.rerun).toHaveLength(1);
  expect(w.sent.some(message => message.message.includes('infrastructure failed again'))).toBe(false);
  w.finishInfra(); // The new attempt completed and failed too.
  w.advance(10);
  await cutter.tick();
  expect(w.sent.some(message => message.message.includes('infrastructure failed again'))).toBe(true);
});

describe('4: payloads from train-bisect.ts at ee0c95f5f7', () => {
  const sha = 'a'.repeat(40);
  const files = (status: 'fail' | 'unobserved' | 'absent', path: string) => ({
    path,
    status,
    ran: status === 'fail',
    tests: status === 'fail' ? 1 : 0,
    failed: status === 'fail' ? 1 : 0,
  });
  const payload = (over: object = {}) => ({
    schemaVersion: 1,
    tier: 'unit',
    sha,
    outcome: 'fail',
    processStatus: 1,
    files: [files('fail', 'a.test.ts'), files('unobserved', 'b.test.ts')],
    ...over,
  });
  const read = (value: object) =>
    readProbe(
      { status: 'completed', conclusion: 'failure' },
      parseProbeResult(JSON.stringify(value)),
      ['a.test.ts', 'b.test.ts'],
      sha,
    );

  test('a reproduced failure plus an unobserved file is red', () => expect(read(payload())).toBe('red'));
  test('a watchdog with partial failing JUnit is infrastructure', () => {
    expect(read(payload({ outcome: 'infra', processStatus: 124 }))).toBe('infra');
    expect(read(payload({ outcome: 'infra', processStatus: 1 }))).toBe('infra');
  });
  test('absent files are green, while missing SHA or process status and abbreviated SHA are refused', () => {
    expect(
      read(
        payload({
          outcome: 'nothing-ran',
          processStatus: 0,
          files: [files('absent', 'a.test.ts'), files('absent', 'b.test.ts')],
        }),
      ),
    ).toBe('green');
    const { sha: _sha, ...noSha } = payload();
    const { processStatus: _status, ...noStatus } = payload();
    expect(read(noSha)).toBe('infra');
    expect(read(noStatus)).toBe('infra');
    expect(read(payload({ sha: sha.slice(0, 7) }))).toBe('infra');
  });
});

test('6: a failed label after opening preserves the train PR and branch; the next tick finishes labeling once', async () => {
  const { w, ports, cfg } = setup();
  let fail = true;
  const cutter = new Cutter(cfg, {
    ...ports,
    gh: {
      ...ports.gh,
      addLabels: async (n, labels) => {
        if (fail) {
          fail = false;
          throw new Error('label refused');
        }
        await ports.gh.addLabels(n, labels);
      },
    },
  });
  await expect(cutter.tick()).rejects.toThrow('label refused');
  expect(w.train).toBeDefined();
  expect(w.deletedBranches).toEqual([]);
  expect(w.state.current?.prNumber).toBe(w.train?.number);
  await cutter.tick();
  expect(w.writes.filter(write => write === 'gh.open')).toHaveLength(1);
  expect(w.writes.filter(write => write === 'git.publish train/1')).toHaveLength(1);
  expect(w.train?.labels).toEqual(new Set(['train']));
});

describe('7: live GitHub manifests and landing targets', () => {
  test('a process dying after a re-cut push recovers its head, base and members, then can re-cut and land', async () => {
    const { w, ports, cfg } = setup();
    const cutter = new Cutter(cfg, ports);
    await cutter.tick();
    const oldHead = w.state.current?.headSha;
    w.prs.get(2)!.headSha = 'ab2d0de2';
    w.prs.get(2)!.labels.delete('ready');
    const crashing = new Cutter(cfg, {
      ...ports,
      git: {
        ...ports.git,
        publish: async (ref, lease) => {
          await ports.git.publish(ref, lease);
          throw new Error('process died after push');
        },
      },
    });
    await expect(crashing.tick()).rejects.toThrow('process died');
    expect(w.state.current?.headSha).toBe(oldHead);
    expect(w.train?.headSha).not.toBe(oldHead);
    await cutter.tick();
    expect(w.state.current?.headSha).toBe(w.train?.headSha);
    expect(w.state.current?.members.map(m => m.pr)).toEqual([1, 3, 4, 5]);
    w.prs.get(3)!.headSha = 'ab3d0de2';
    w.prs.get(3)!.labels.delete('ready');
    await cutter.tick(); // Uses the live lease, not the stale pre-crash SHA.
    expect(w.state.current?.members.map(m => m.pr)).toEqual([1, 4, 5]);
    w.finish();
    await cutter.land();
    expect(w.merged).toHaveLength(1);
  });

  test.each(['base', 'fork', 'manifest', 'moved-base'])('a green status cannot land an invalid %s', async kind => {
    const { w, ports, cfg } = setup();
    const cutter = new Cutter(cfg, ports);
    await cutter.tick();
    w.finish();
    const train = w.train!;
    if (kind === 'base') train.baseRef = 'main';
    if (kind === 'fork') train.headRepository = 'someone/ferretry';
    if (kind === 'manifest') train.headMessage = 'not a manifest';
    if (kind === 'moved-base') w.baseSha = 'ba5e0002';
    try {
      await cutter.land();
    } catch {
      /* Invalid open train is refused during reconciliation. */
    }
    expect(w.merged).toEqual([]);
  });

  test('a different live manifest is authoritative even when the cached PR number matches', async () => {
    const { w, ports, cfg } = setup();
    const cutter = new Cutter(cfg, ports);
    await cutter.tick();
    w.train!.headSha = 'a'.repeat(40);
    w.baseSha = 'ba5e0002';
    w.train!.headMessage = formatManifest({
      n: 1,
      baseSha: 'ba5e0002',
      members: [{ pr: 1, sha: w.prs.get(1)!.headSha }],
    });
    await cutter.status();
    // status is read-only; a tick persists reconciliation.
    await cutter.tick();
    expect(w.state.current?.baseSha).toBe('ba5e0002');
    expect(w.state.current?.headSha).toBe('a'.repeat(40));
    expect(w.state.current?.members.map(m => m.pr)).toEqual([1]);
  });
});

describe('8: express trains are feasible before the running train is aborted', () => {
  test('a hotfix blocked on an ineligible dependency does not repeatedly discard healthy runs', async () => {
    const { w, ports, cfg } = setup();
    const cutter = new Cutter(cfg, ports);
    await cutter.tick();
    const first = w.train?.number;
    w.ready(99, { body: 'Depends-On: #98' }).labels.add('hotfix');
    w.pr(98);
    for (let i = 0; i < 3; i++) await cutter.tick();
    expect(w.train?.number).toBe(first);
    expect(w.writes.filter(write => write.startsWith('gh.close'))).toEqual([]);
  });

  test('a hotfix whose dependency closure exceeds maxSize cannot abort the current train', async () => {
    const { w, ports } = setup();
    const cutter = new Cutter(loadConfig({ maxSize: 2 }), ports);
    await cutter.tick();
    const first = w.train?.number;
    w.ready(98);
    w.ready(99, { body: 'Depends-On: #98' });
    w.ready(100, { body: 'Depends-On: #99' }).labels.add('hotfix');
    await cutter.tick();
    expect(w.train?.number).toBe(first);
  });

  test('an express train carries its dependency from the current train, and waits for busy runners', async () => {
    const { w, ports, cfg } = setup();
    const cutter = new Cutter(cfg, ports);
    await cutter.tick();
    const first = w.train?.number;
    w.ready(99, { body: 'Depends-On: #1' }).labels.add('hotfix');
    w.queuedMinutes = 10;
    await cutter.tick();
    expect(w.train?.number).toBe(first);
    w.queuedMinutes = 0;
    await cutter.tick();
    expect(w.train?.number).not.toBe(first);
    expect(w.train && w.membersOf(w.train)).toEqual([1, 99]);
  });
});
