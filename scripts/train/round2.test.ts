import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GhApi } from './adapters/api.ts';
import { GhAdapter } from './adapters/gh.ts';
import type { Runner } from './adapters/runner.ts';
import { FileState } from './adapters/state.ts';
import { classify } from './lib/attribution.ts';
import { Cutter } from './service.ts';
import { loadConfig, World } from './tests/world.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function reboot(w: World): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'train-round2-'));
  dirs.push(dir);
  const disk = new FileState(
    dir,
    () => {},
    () => w.now.getTime(),
  );
  await disk.save(w.state);
  w.state = await disk.load();
}

function setup() {
  const w = new World();
  for (const n of [1, 2, 3, 4, 5]) w.ready(n, { waited: 100 - n });
  return { w, ports: w.ports(), cfg: loadConfig() };
}

function adapter(runner: Runner): GhAdapter {
  const cfg = loadConfig();
  const clock = { now: () => 1000, sleep: async () => {} };
  return new GhAdapter(cfg, new GhApi(cfg, runner, clock, { get: () => undefined, set: () => {} }), runner, clock);
}

test('R2.1: a prefix dispatch interrupted after GitHub accepted it resumes the persisted SHA and label', async () => {
  const { w, ports } = setup();
  w.prs.get(2)!.breaks = ['packages/core/kernel/tests/unit/a.test.ts'];
  let interrupt = true;
  const gh = adapter({
    async run(command, options) {
      let body: unknown;
      if (command.includes('GET')) {
        body = {
          workflow_runs: [...w.runs.values()].map(run => ({
            id: run.id,
            display_title: `Train bisect ${run.tier} ${run.label} @ ${run.ref}`,
          })),
        };
      } else {
        const input = JSON.parse(options?.input ?? '{}').inputs;
        const run = await ports.gh.dispatchBisect({
          ref: input.ref,
          files: input.files.split('\n'),
          tier: input.tier,
          label: input.label,
        });
        if (input.ref !== w.baseSha && interrupt) {
          // The durable checkpoint must exist already, even if the tick's finally block never executes.
          const pending = w.state.current?.bisect?.probes.at(-1);
          expect(pending?.sha).toBe(input.ref);
          expect(pending?.runs).toEqual([]);
          interrupt = false;
          throw new Error('interrupted after dispatch');
        }
        body = { workflow_run_id: run };
      }
      return { status: 0, stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify(body)}`, stderr: '' };
    },
  });
  const cutter = new Cutter(loadConfig(), {
    ...ports,
    gh: { ...ports.gh, dispatchBisect: gh.dispatchBisect.bind(gh) },
  });
  await cutter.tick();
  w.finish();
  await cutter.tick(); // Bare base.
  w.advance(10);
  w.completeProbes();
  await expect(cutter.tick()).rejects.toThrow('interrupted after dispatch');
  const paid = [...w.runs.values()].find(run => run.ref !== w.baseSha)!;
  await reboot(w);
  w.advance(10);
  await cutter.tick();
  expect(w.state.current?.bisect?.probes.at(-1)?.sha).toBe(paid.ref);
  expect(w.state.current?.bisect?.probes.at(-1)?.runs).toEqual([{ tier: paid.tier, runId: paid.id }]);
  expect(w.runs.size).toBe(2);
  expect(w.writes.filter(write => write.startsWith('git.probe'))).toHaveLength(1);
});

test('R2.2: a shard timeout and dependent judges rerun once; an independent judge or guarantee failure stays unknown', async () => {
  const { w, ports, cfg } = setup();
  // lost: shard (a) timed out and its coverage is missing. independent: the judge's ledger fails on its own account.
  // green: every part passed, so a ledger and guarantee miss is real. wrongPart: the missing coverage is not the lost part's (shard-1 is in part a, shard-7 in part b: config/test-groups.json).
  let mode: 'lost' | 'independent' | 'green' | 'wrongPart' = 'lost';
  const gh = adapter({
    async run(command) {
      const endpoint = command.find(arg => arg.startsWith('repos/')) ?? '';
      const logOf = /jobs\/(\d+)\/logs$/u.exec(endpoint)?.[1];
      const body = endpoint.endsWith('/logs')
        ? undefined
        : endpoint.includes('/jobs?')
          ? {
              jobs: [
                {
                  id: 1,
                  name: 'Integration Shards (a)',
                  conclusion: mode === 'green' ? 'success' : 'timed_out',
                  labels: [],
                  steps: [{ conclusion: mode === 'green' ? 'success' : 'timed_out' }],
                },
                {
                  id: 2,
                  name: 'Integration Tests',
                  conclusion: 'failure',
                  labels: [],
                  steps: [
                    {
                      name: 'Judge every group (ledger, guarantees, parity ticks)',
                      conclusion: 'failure',
                    },
                    { name: 'Fail when a part failed', conclusion: mode === 'green' ? 'success' : 'failure' },
                  ],
                },
                {
                  id: 4,
                  name: 'Strict Guarantees',
                  conclusion: 'failure',
                  labels: [],
                  steps: [{ name: 'Count the strict guarantees', conclusion: 'failure' }],
                },
                { id: 3, name: 'Full CI', conclusion: 'failure', labels: [], steps: [{ conclusion: 'failure' }] },
              ],
            }
          : {
              id: 42,
              html_url: 'https://github.com/kirinnee/ferretry/actions/runs/42',
              head_sha: w.train?.headSha,
              status: 'completed',
              conclusion: 'failure',
              run_attempt: 1,
            };
      return {
        status: 0,
        stderr: '',
        stdout:
          body === undefined
            ? [
                mode === 'lost' && '❌ No coverage artifact found at coverage/int/groups/shard-1/lcov.info',
                mode === 'wrongPart' && '❌ No coverage artifact found at coverage/int/groups/shard-7/lcov.info',
                mode === 'independent' && '❌ coverage/int/groups/shard-3 is below 100%',
                mode === 'green' && '❌ adapters/x.ts is below 100%',
                mode !== 'green' && `❌ an integration part ended failure; its shards say which file (job ${logOf})`,
              ]
                .filter(Boolean)
                .join('\n')
            : `HTTP/2.0 200 OK\n\n${JSON.stringify(body)}`,
      };
    },
  });
  const verdict = { state: 'failure' as const, url: 'https://github.com/kirinnee/ferretry/actions/runs/42' };
  const cutter = new Cutter(cfg, {
    ...ports,
    gh: {
      ...ports.gh,
      failureReport: sha => gh.failureReport(sha, verdict),
    },
  });
  await cutter.tick();
  w.finishInfra();
  const report = await gh.failureReport(w.train!.headSha, verdict);
  expect(report && classify(report).kind).toBe('infra');
  await cutter.tick();
  expect(w.rerun).toEqual([42]);
  expect(w.state.current?.infraReruns).toBe(1);
  for (const other of ['independent', 'green', 'wrongPart'] as const) {
    mode = other;
    const report = await gh.failureReport(w.train!.headSha, verdict);
    expect(report && classify(report).kind).toBe('unknown');
  }
});

test.each(['before-create', 'after-create', 'after-create-unlisted'])(
  'R2.3: recover a partial opening %s on its original published branch',
  async outcome => {
    const { w, ports, cfg } = setup();
    let interrupt = true;
    let replayed = false;
    const reader = adapter({
      async run(command) {
        expect(command.some(arg => arg.includes('pulls?state=all&head=kirinnee%3Atrain%2F1'))).toBe(true);
        const body = [...w.trains.values()].map(train => ({
          number: train.number,
          html_url: `https://github.com/kirinnee/ferretry/pull/${train.number}`,
          state: train.state.toLowerCase(),
          head: { sha: train.headSha, repo: { full_name: train.headRepository } },
          base: { ref: train.baseRef },
        }));
        return { status: 0, stderr: '', stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify(body)}` };
      },
    });
    const cutter = new Cutter(cfg, {
      ...ports,
      gh: {
        ...ports.gh,
        findTrainPr: reader.findTrainPr.bind(reader),
        snapshot: async () => {
          const snapshot = await ports.gh.snapshot();
          if (outcome === 'after-create-unlisted' && w.state.opening !== undefined) return { ...snapshot, trains: [] };
          return {
            ...snapshot,
            trains: snapshot.trains.map(train => ({
              ...train,
              trainCi: replayed ? train.trainCi : { state: 'none' as const },
            })),
          };
        },
        openTrainPr: async input => {
          if (!interrupt) return ports.gh.openTrainPr(input);
          interrupt = false;
          expect(w.state.opening?.train.headSha).toBe(input.headSha);
          if (outcome !== 'before-create') await ports.gh.openTrainPr(input);
          throw new Error('create interrupted');
        },
      },
    });
    await expect(cutter.tick()).rejects.toThrow('create interrupted');
    const head = w.state.opening!.train.headSha;
    await reboot(w);
    const beforeStatus = w.writes.length;
    await cutter.status();
    expect(w.writes).toHaveLength(beforeStatus);
    if (w.train !== undefined) w.finish(); // Full CI can finish before the train label is recovered.
    await cutter.tick();
    expect(w.train?.headSha).toBe(head);
    expect(w.state.opening).toBeUndefined();
    expect(w.train?.labels).toEqual(new Set(['train']));
    expect(w.writes.filter(write => write === 'git.publish train/1')).toHaveLength(1);
    expect(w.writes.filter(write => write === 'gh.open')).toHaveLength(1);
    expect(w.deletedBranches).toEqual([]);
    w.finish();
    await cutter.tick();
    expect(w.state.current?.phase).toBe('testing'); // Full CI alone is never the merge gate.
    replayed = true; // PR 4 publishes Train CI from the completed full run after the inert label arrives.
    await cutter.tick();
    expect(w.state.current?.phase).toBe('green');
    expect(w.writes.filter(write => write === 'gh.open')).toHaveLength(1);
    expect(w.rerun).toEqual([]);
  },
);

test.each(['testing', 'green', 'base-red', 'manual-land'] as const)(
  'R2.4: remote base movement with unchanged members re-cuts from %s',
  async phase => {
    const { w, ports } = setup();
    let remoteBase = w.baseSha;
    const cutter = new Cutter(loadConfig({ land: { auto: true } }), {
      ...ports,
      git: {
        ...ports.git,
        fetch: async () => {
          await ports.git.fetch();
          w.baseSha = remoteBase;
        },
      },
    });
    await cutter.tick();
    const head = w.train!.headSha;
    const members = w.state.current!.members;
    w.finish();
    if (phase === 'green' || phase === 'base-red') w.state = { ...w.state, current: { ...w.state.current!, phase } };
    remoteBase = 'ba5e0002'; // The local tracking ref remains stale until fetch.
    expect(w.baseSha).not.toBe(remoteBase);
    if (phase === 'manual-land') await cutter.land();
    else await cutter.tick();
    expect(w.state.current?.baseSha).toBe(remoteBase);
    expect(w.state.current?.headSha).not.toBe(head);
    expect(w.state.current?.members).toEqual(members);
    expect(w.state.current?.phase).toBe('testing');
    expect(w.merged).toEqual([]);
  },
);

test('R2.5: a waiting express cut allows member reconciliation, CI polling and automatic landing', async () => {
  const { w, ports } = setup();
  const cutter = new Cutter(loadConfig({ land: { auto: true } }), ports);
  await cutter.tick();
  const first = w.train!.number;
  w.ready(99, { body: 'Depends-On: #1' }).labels.add('hotfix');
  w.queuedMinutes = 10;
  w.prs.get(2)!.headSha = 'ab2-new';
  w.prs.get(2)!.labels.delete('ready');
  await cutter.tick();
  expect(w.train?.number).toBe(first);
  expect(w.train && w.membersOf(w.train)).toEqual([1, 3, 4, 5]);
  w.finish();
  await cutter.tick();
  expect(w.merged).toHaveLength(1);
  expect(w.writes.filter(write => write.startsWith('gh.close'))).toEqual([]);
  expect(w.writes.filter(write => write === 'gh.open')).toHaveLength(1);
  w.queuedMinutes = 0;
  await cutter.tick();
  expect(w.train && w.membersOf(w.train)).toEqual([99]);
  expect(w.state.current?.kind).toBe('express');
});

test('R2.6: a plugin-only train uses one train/* opening and only the inert train label', async () => {
  const { w, ports, cfg } = setup();
  const opened: string[] = [];
  const labels: string[] = [];
  const cutter = new Cutter(cfg, {
    ...ports,
    gh: {
      ...ports.gh,
      openTrainPr: async input => {
        opened.push(input.branch);
        expect([...w.prs.values()].every(pr => pr.files.every(file => file.startsWith('packages/plugins/')))).toBe(
          true,
        );
        return ports.gh.openTrainPr(input);
      },
      addLabels: async (number, added) => {
        labels.push(...added);
        await ports.gh.addLabels(number, added);
      },
    },
  });
  await cutter.tick();
  await cutter.tick();
  expect(opened).toEqual(['train/1']);
  expect(labels).toEqual(['train']);
  expect(w.writes.filter(write => write === 'git.publish train/1')).toHaveLength(1);
  // Perf on a train head is report-only in PR 4 (Ready CI), so opening needs no perf label or switch here.
});
