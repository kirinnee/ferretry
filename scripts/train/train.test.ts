/**
 * The cutter against an in-memory world (tests/world.ts): the real `Cutter`, the real pure lib, fake ports. Each test
 * names one rule of the doctrine page (docs/standards/ci-cd/merge-train.md) and drives ticks until it shows.
 */
import { describe, expect, test } from 'bun:test';
import { dryRun } from './dry-run.ts';
import { Cutter, WrongAccount } from './service.ts';
import { loadConfig, World } from './tests/world.ts';

function setup(override: Record<string, unknown> = {}) {
  const w = new World();
  const cfg = loadConfig(override);
  const cutter = new Cutter(cfg, w.ports());
  return { w, cfg, cutter, tick: () => cutter.tick() };
}
type Env = ReturnType<typeof setup>;

/** Ticks of ten minutes: probes finish, a pending train gets its verdict, until `until` says stop. */
async function settle(env: Env, until: () => boolean, max = 40): Promise<void> {
  for (let i = 0; i < max && !until(); i++) {
    env.w.advance(10);
    env.w.completeProbes();
    const train = env.w.train;
    if (train?.ci === 'pending') env.w.finish(train);
    await env.tick();
  }
  expect(until()).toBe(true);
}

/** Four ready PRs, oldest first (1 is the oldest). */
function four(w: World): void {
  for (const n of [1, 2, 3, 4]) w.ready(n, { waited: 50 - n * 10 });
}

const members = (w: World): number[] => (w.train === undefined ? [] : w.membersOf(w.train));
const lastLine = (text: string | undefined): string => (text ?? '').split('\n').at(-1) ?? '';

describe('config', () => {
  test('the committed file parses, and every knob is required', () => {
    expect(() => loadConfig()).not.toThrow();
    expect(loadConfig().onRed.mode).toBe('eject-first');
    expect(loadConfig().maxSize).toBe(15);
    expect(loadConfig().timeZone).toBe('America/Los_Angeles');
  });
  test('an unknown key, a wrong type and a bad zone fail loudly', () => {
    expect(() => loadConfig({ nope: 1 })).toThrow('nope: unknown key');
    expect(() => loadConfig({ maxSize: 'ten' })).toThrow('maxSize');
    expect(() => loadConfig({ timeZone: 'Mars/Base' })).toThrow('not an IANA time zone');
    expect(() => loadConfig({ onRed: { mode: 'yolo' } })).toThrow('onRed.mode');
  });
});

describe('when it cuts', () => {
  test('below the day threshold nothing is cut; at the threshold one train is', async () => {
    const { w, tick } = setup();
    w.ready(1);
    w.ready(2);
    w.ready(3);
    await tick();
    expect(w.train).toBeUndefined();
    w.ready(4);
    await tick();
    expect(members(w)).toEqual([4, 3, 2, 1].sort((a, b) => a - b).length === 4 ? members(w) : []);
    expect(members(w).sort()).toEqual([1, 2, 3, 4]);
    expect(w.train?.labels).toEqual(new Set(['train']));
  });

  test('the oldest eligible PR waiting 2 hours cuts a train of one', async () => {
    const { w, tick } = setup();
    w.ready(1, { waited: 121 });
    await tick();
    expect(members(w)).toEqual([1]);
  });

  test('a train is cut in order, oldest ready first, and each member is told once, ending in a command', async () => {
    const { w, tick } = setup();
    four(w);
    await tick();
    expect(members(w)).toEqual([1, 2, 3, 4]);
    await tick();
    for (const n of [1, 2, 3, 4]) {
      expect(w.comments.get(n)).toHaveLength(1);
      expect(lastLine(w.comments.get(n)?.[0])).toBe(`Next: \`bun scripts/train/train.ts status --pr ${n}\``);
    }
  });

  test('never two trains: a second tick with more ready PRs cuts nothing', async () => {
    const { w, tick } = setup();
    four(w);
    await tick();
    for (const n of [5, 6, 7, 8]) w.ready(n);
    await tick();
    expect([...w.trains.values()].filter(t => t.state === 'OPEN')).toHaveLength(1);
  });

  test('the review hold: ≥ 2 PRs in review hold the cut for 30 minutes, once', async () => {
    const { w, tick } = setup();
    four(w);
    w.pr(50).labels.add('reviewing');
    w.pr(51).labels.add('reviewing');
    await tick();
    expect(w.train).toBeUndefined();
    expect(w.state.reviewHoldSince).toBeDefined();
    w.advance(20);
    await tick();
    expect(w.train).toBeUndefined();
    w.advance(11);
    await tick();
    expect(members(w)).toEqual([1, 2, 3, 4]);
    expect(w.state.reviewHoldSince).toBeUndefined();
  });

  test('a hold file pauses cutting', async () => {
    const { w, tick } = setup();
    four(w);
    w.hold = true;
    await tick();
    expect(w.train).toBeUndefined();
    w.hold = false;
    await tick();
    expect(w.train).toBeDefined();
  });

  test('full paid runners (a job queued > 3 min) wait; load never matters', async () => {
    const { w, tick } = setup();
    four(w);
    w.queuedMinutes = 5;
    await tick();
    expect(w.train).toBeUndefined();
    expect(w.state.namespaceBusySince).toBeDefined();
    w.queuedMinutes = 1;
    await tick();
    expect(w.train).toBeDefined();
    expect(w.state.namespaceBusySince).toBeUndefined();
  });

  test('train-now ignores thresholds but waits for busy runners; the label is spent after cutting', async () => {
    const { w, tick } = setup();
    w.ready(1).labels.add('train-now');
    w.queuedMinutes = 30;
    await tick();
    expect(w.train).toBeUndefined();
    w.queuedMinutes = 0;
    await tick();
    expect(members(w)).toEqual([1]);
    expect(w.prs.get(1)?.labels.has('train-now')).toBe(false);
  });

  test('night: nothing before 03:00 PT, then everything eligible leaves, up to the cap', async () => {
    const { w, tick } = setup();
    w.setPst('02:00');
    w.ready(1);
    w.ready(2);
    await tick();
    expect(w.train).toBeUndefined();
    w.setPst('03:05');
    await tick();
    expect(members(w)).toEqual([1, 2]);
    expect(w.state.current?.kind).toBe('night');
  });

  test('night: the night cut is spent once per night, and a train after it waits for the day', async () => {
    const { w, tick, cutter } = setup({ night: { followOn: false } });
    w.setPst('03:05');
    w.ready(1);
    await tick();
    w.finish();
    await tick();
    await cutter.land();
    await tick();
    expect(w.state.landing).toBeUndefined();
    w.ready(2);
    w.advance(30);
    await tick();
    expect(w.train).toBeUndefined();
  });

  test('night follow-on: after a night train lands, the next is cut at once while PRs remain', async () => {
    const { w, tick, cutter } = setup();
    w.setPst('03:05');
    w.ready(1);
    w.ready(2);
    await tick();
    w.finish();
    await tick();
    await cutter.land();
    await tick(); // every member reads MERGED: the branch goes and the follow-on is armed
    expect(w.deletedBranches).toContain('train/1');
    expect(w.state.followOn).toBe(true);
    w.ready(3);
    w.advance(10);
    await tick();
    expect(members(w)).toEqual([3]);
    expect(w.state.current?.kind).toBe('follow-on');
  });

  test('hotfix: the open train is aborted (naming the CI thrown away), an express train of the hotfix runs, old members keep ready', async () => {
    const { w, tick } = setup();
    four(w);
    await tick();
    const first = w.train?.number as number;
    w.ready(99).labels.add('hotfix');
    w.advance(10);
    await tick();
    expect(w.trains.get(first)?.state).toBe('CLOSED');
    expect(w.comments.get(first)?.at(-1)).toContain('threw away about 240 vCPU-minutes');
    expect(members(w)).toEqual([99]);
    expect(w.state.current?.kind).toBe('express');
    for (const n of [1, 2, 3, 4]) expect(w.prs.get(n)?.labels.has('ready')).toBe(true);
    expect(w.deletedBranches).toContain('train/1');
  });
});

describe('order, stacks and conflicts', () => {
  test('After: / Depends-On: put a PR behind what it needs; a dependency that is merged is satisfied', async () => {
    const { w, tick } = setup();
    w.ready(5, { waited: 60, body: 'After: #6' });
    w.ready(6, { waited: 20 });
    w.ready(7, { waited: 30, body: 'Depends-On: #77' });
    w.pr(77, { state: 'MERGED' });
    await tick();
    w.advance(100);
    await tick();
    expect(members(w)).toEqual([7, 6, 5]);
  });

  test('a PR whose dependency is neither merged nor in the train waits, with a comment ending in a command', async () => {
    const { w, tick } = setup();
    w.ready(1, { waited: 130 });
    w.ready(2, { waited: 130, body: 'After: #99' });
    w.pr(99);
    await tick();
    expect(members(w)).toEqual([1]);
    expect(lastLine(w.comments.get(2)?.[0])).toBe('Next: `bun scripts/train/train.ts status --pr 2`');
  });

  test('a cycle waits as a whole', async () => {
    const { w, tick } = setup();
    w.ready(30, { waited: 130, body: 'After: #31' });
    w.ready(31, { waited: 130, body: 'After: #30' });
    await tick();
    expect(w.train).toBeUndefined();
  });

  test('a PR that conflicts is left out with the rebase command; its dependant waits too; the rest ride', async () => {
    const { w, tick } = setup();
    const clash = ['packages/plugins/shared/src/c.ts'];
    w.ready(1, { waited: 100, files: clash });
    w.ready(3, { waited: 99 });
    w.ready(4, { waited: 98 });
    w.ready(2, { waited: 90, files: clash, conflicts: new Set([1]) });
    w.ready(6, { waited: 80, body: 'After: #2' });
    await tick();
    expect(members(w)).toEqual([1, 3, 4]);
    expect(w.comments.get(2)?.[0]).toContain('conflicts with rebuild/5.0-after + #1');
    expect(lastLine(w.comments.get(2)?.[0])).toBe(
      'Next: `git fetch origin && git rebase origin/rebuild/5.0-after && git push --force-with-lease`',
    );
    expect(w.prs.get(2)?.labels.has('ready')).toBe(true);
    expect(w.comments.get(6)?.[0]).toContain('#2');
  });

  test('a stacked PR: Depends-On is written BEFORE the retarget; it rides only after Ready CI reruns green, behind its parent', async () => {
    const { w, tick } = setup();
    w.ready(10, { waited: 30 });
    w.ready(11, { waited: 25, baseRef: 'feat/10' });
    w.ready(12, { waited: 20 });
    w.ready(13, { waited: 20 });
    await tick();
    expect(w.writes.indexOf('gh.edit 11')).toBeGreaterThan(-1);
    expect(w.prs.get(11)?.body).toContain('Depends-On: #10');
    expect(w.prs.get(11)?.baseRef).toBe('rebuild/5.0-after');
    expect(w.train).toBeUndefined(); // Ready CI has not rerun on the new base
    expect(lastLine(w.comments.get(11)?.[0])).toBe('Next: `bun scripts/train/train.ts status --pr 11`');
    w.advance(5);
    (w.prs.get(11) as { readyCi: unknown }).readyCi = { state: 'success', at: w.at(1) };
    w.advance(2);
    await tick();
    expect(members(w)).toEqual([10, 11, 12, 13]);
  });

  test('a stacked child never rides without its parent, and leaves a train its parent is ejected from', async () => {
    const { w, tick } = setup();
    w.ready(10, { waited: 50, breaks: ['packages/plugins/p10/tests/unit/a.test.ts'] });
    w.ready(11, { waited: 40, body: 'Depends-On: #10' });
    w.ready(12, { waited: 30 });
    w.ready(13, { waited: 20 });
    await tick();
    expect(members(w)).toEqual([10, 11, 12, 13]);
    await settle(
      { w, tick, cfg: loadConfig(), cutter: new Cutter(loadConfig(), w.ports()) },
      () => w.train?.ci === 'success',
    );
    expect(members(w)).toEqual([12, 13]);
    expect(w.prs.get(10)?.labels.has('train-ejected')).toBe(true);
    expect(w.prs.get(11)?.labels.has('ready')).toBe(true); // left with its parent, still ready
    expect(w.comments.get(11)?.at(-1)).toContain('depends on ejected #10');
  });
});

describe('a train that moves', () => {
  test('a member pushed after the cut loses ready: it leaves, the train is re-cut without it (same PR, same branch)', async () => {
    const { w, tick } = setup();
    four(w);
    await tick();
    const number = w.train?.number;
    const head = w.train?.headSha;
    const pr = w.prs.get(2);
    if (pr !== undefined) {
      pr.headSha = 'ab2d0de2';
      pr.labels.delete('ready');
    }
    w.advance(10);
    await tick();
    expect(w.train?.number).toBe(number);
    expect(w.train?.headSha).not.toBe(head);
    expect(members(w)).toEqual([1, 3, 4]);
    expect(lastLine(w.comments.get(2)?.at(-1))).toBe('Next: `task pr:ready 2`');
  });

  test('a member pushed and re-readied with a green Ready CI rides at its new head (re-cut)', async () => {
    const { w, tick } = setup();
    four(w);
    await tick();
    const pr = w.prs.get(3);
    if (pr !== undefined) {
      pr.headSha = 'ab3d0de2';
      pr.readyCi = { state: 'success', at: w.at(1) };
    }
    w.advance(10);
    await tick();
    expect(w.state.current?.members.find(m => m.pr === 3)?.sha).toBe('ab3d0de2');
    expect(members(w)).toEqual([1, 2, 3, 4]);
  });

  test('a member that moved while its Ready CI is pending: the train waits and never reports green', async () => {
    const { w, tick } = setup();
    four(w);
    await tick();
    const pr = w.prs.get(3);
    if (pr !== undefined) {
      pr.headSha = 'ab3d0de2';
      pr.readyCi = { state: 'pending' };
    }
    w.finish();
    w.advance(10);
    await tick();
    expect(w.state.current?.phase).toBe('testing');
    expect(w.sent.filter(s => s.kind === 'action')).toHaveLength(0);
  });

  test('a closed member leaves; a train with nobody left is aborted', async () => {
    const { w, tick } = setup();
    w.ready(1, { waited: 130 });
    await tick();
    const first = w.train?.number as number;
    (w.prs.get(1) as { state: string }).state = 'CLOSED';
    w.advance(10);
    await tick();
    expect(w.trains.get(first)?.state).toBe('CLOSED');
    expect(w.state.current).toBeUndefined();
  });
});

describe('a red train', () => {
  test('eject-first: scope names the one owner; the train is REBUILT without it (no revert), reran, and lands', async () => {
    const env = setup();
    const { w, tick } = env;
    four(w);
    w.prs.get(3)!.breaks = ['packages/plugins/p3/tests/unit/a.test.ts'];
    await tick();
    const number = w.train?.number;
    const builds = w.writes.filter(x => x.startsWith('git.build')).length;
    await settle(env, () => w.train?.ci === 'success');
    expect(w.train?.number).toBe(number);
    expect(members(w)).toEqual([1, 2, 4]);
    expect(w.writes.filter(x => x.startsWith('git.build')).length).toBe(builds + 1);
    expect(w.writes.filter(x => x === 'git.publish train/1')).toHaveLength(2);
    expect(w.writes.join(' ')).not.toContain('revert');
    expect(w.prs.get(3)?.labels.has('ready')).toBe(false);
    expect(w.prs.get(3)?.labels.has('train-ejected')).toBe(true);
    expect(lastLine(w.comments.get(3)?.at(-1))).toBe('Next: `task ci:prove && git push && task pr:ready 3`');
    expect(w.sent.some(s => s.kind === 'blocker' && s.message.includes('ejected #3'))).toBe(true);
    // The ejected PR is not re-cut into the next train until it has a new head.
    expect(w.state.ejectedAt['3']).toBe('ab3c0de1');
  });

  test('an ejected PR re-added at the SAME head does not rejoin; a pushed fix does', async () => {
    const env = setup();
    const { w, tick } = env;
    four(w);
    w.prs.get(3)!.breaks = ['packages/plugins/p3/tests/unit/a.test.ts'];
    await tick();
    await settle(env, () => w.train?.ci === 'success');
    await env.cutter.land();
    await tick();
    w.prs.get(3)!.labels.add('ready');
    w.ready(8, { waited: 130 });
    w.advance(10);
    await tick();
    expect(members(w)).toEqual([8]);
    expect(w.prs.get(3)?.labels.has('train-ejected')).toBe(true);
  });

  test('two culprits in one package: bisect by prefixes finds the first, the rebuilt train finds the second', async () => {
    const env = setup();
    const { w, tick } = env;
    for (const n of [1, 2, 3, 4, 5]) w.ready(n, { waited: 100 - n });
    const shared = ['packages/plugins/shared/tests/unit/a.test.ts'];
    for (const n of [2, 4]) {
      const pr = w.prs.get(n);
      if (pr !== undefined) {
        pr.plugins = [`packages/plugins/p${n}`, 'packages/plugins/shared'];
        pr.breaks = shared;
      }
    }
    await tick();
    await settle(env, () => w.train?.ci === 'success');
    expect(members(w)).toEqual([1, 3, 5]);
    expect(w.prs.get(2)?.labels.has('train-ejected')).toBe(true);
    expect(w.prs.get(4)?.labels.has('train-ejected')).toBe(true);
    // Prefix probes: the base, then 2 members (red), then 1 member (green); probe branches are cleaned up.
    const probes = [...w.runs.values()];
    expect(probes.slice(0, 3).map(run => run.result)).toEqual(['green', 'red', 'green']);
    expect(w.deletedBranches.some(b => b.startsWith('train-probe/'))).toBe(true);
  });

  test('a prefix is never an independent half: probe k holds the FIRST k members in train order', async () => {
    const env = setup();
    const { w, tick } = env;
    for (const n of [1, 2, 3, 4]) w.ready(n, { waited: 100 - n });
    for (const n of [2, 3]) {
      const pr = w.prs.get(n);
      if (pr !== undefined) {
        pr.plugins = [`packages/plugins/p${n}`, 'packages/plugins/shared'];
        pr.breaks = ['packages/plugins/shared/tests/unit/a.test.ts'];
      }
    }
    await tick();
    await settle(env, () => w.writes.some(x => x.startsWith('git.probe')));
    expect(w.writes.filter(x => x.startsWith('git.probe'))[0]).toBe('git.probe 1-2');
  });

  test('infra only (a job cancelled, no failing test): failed jobs are rerun ONCE, nobody is blamed', async () => {
    const { w, tick } = setup();
    four(w);
    await tick();
    w.finishInfra();
    w.advance(10);
    await tick();
    expect(w.rerun).toHaveLength(1);
    expect(w.state.current?.phase).toBe('testing');
    expect(members(w)).toEqual([1, 2, 3, 4]);
    w.finishInfra();
    w.advance(10);
    await tick();
    expect(w.rerun).toHaveLength(1);
    expect(w.sent.some(s => s.kind === 'blocker' && s.message.includes('infrastructure failed again'))).toBe(true);
    for (const n of [1, 2, 3, 4]) expect(w.prs.get(n)?.labels.has('train-ejected')).toBe(false);
  });

  test('a test red beside a cancelled job is NOT infra: it goes to attribution', async () => {
    const env = setup();
    const { w, tick } = env;
    four(w);
    w.prs.get(2)!.breaks = ['packages/plugins/p2/tests/unit/a.test.ts'];
    await tick();
    w.finish();
    (w.train?.failure?.jobs as unknown as unknown[]).push({
      name: 'Integration Tests',
      conclusion: 'cancelled',
      kind: 'int',
      files: [],
      runnerLost: true,
    });
    w.advance(10);
    await tick();
    expect(w.rerun).toHaveLength(0);
    expect(w.prs.get(2)?.labels.has('train-ejected')).toBe(false);
    await settle(env, () => w.prs.get(2)?.labels.has('train-ejected') === true);
    expect(w.prs.get(2)?.labels.has('train-ejected')).toBe(true);
  });

  test('base red: the same files are red on the bare base, nobody is blamed, the train waits, then re-cuts on the moved base', async () => {
    const env = setup();
    const { w, tick } = env;
    for (const n of [1, 2, 3, 4]) w.ready(n, { waited: 100 - n });
    const file = 'packages/plugins/shared/tests/unit/a.test.ts';
    for (const n of [2, 3]) {
      const pr = w.prs.get(n);
      if (pr !== undefined) {
        pr.plugins = [`packages/plugins/p${n}`, 'packages/plugins/shared'];
        pr.breaks = [file];
      }
    }
    w.baseBreaks.add(file);
    await tick();
    await settle(env, () => w.state.current?.phase === 'base-red');
    expect(w.sent.some(s => s.message.includes('red on the bare base'))).toBe(true);
    for (const n of [1, 2, 3, 4]) expect(w.prs.get(n)?.labels.has('train-ejected')).toBe(false);
    expect(members(w)).toEqual([1, 2, 3, 4]);
    w.baseBreaks.clear();
    w.baseSha = 'ba5e0002';
    w.advance(10);
    await tick();
    expect(w.state.current?.baseSha).toBe('ba5e0002');
    expect(w.state.current?.phase).toBe('testing');
  });

  test('fix-hold: the suspect gets one fix round; its pushed fix is re-cut in; red again = ejected', async () => {
    const env = setup({ onRed: { mode: 'fix-hold' } });
    const { w, tick } = env;
    four(w);
    w.prs.get(3)!.breaks = ['packages/plugins/p3/tests/unit/a.test.ts'];
    await tick();
    w.finish();
    w.advance(10);
    await tick();
    await settle(env, () => w.state.current?.phase === 'fixing');
    expect(w.prs.get(3)?.labels.has('ready')).toBe(true); // not ejected: held for its fix
    expect(w.comments.get(3)?.at(-1)).toContain('One fix round');
    // A fix that does not fix it: pushed, re-readied, Ready CI green, still breaks.
    const pr = w.prs.get(3);
    if (pr !== undefined) {
      pr.headSha = 'ab3d0de2';
      pr.readyCi = { state: 'success', at: w.at(1) };
    }
    w.advance(10);
    await tick();
    expect(w.state.current?.members.find(m => m.pr === 3)?.sha).toBe('ab3d0de2');
    await settle(env, () => w.train?.ci === 'success');
    expect(members(w)).toEqual([1, 2, 4]);
    expect(w.prs.get(3)?.labels.has('train-ejected')).toBe(true);
  });

  test('fix-hold: no fix by the deadline = ejected', async () => {
    const env = setup({ onRed: { mode: 'fix-hold' } });
    const { w, tick } = env;
    four(w);
    w.prs.get(3)!.breaks = ['packages/plugins/p3/tests/unit/a.test.ts'];
    await tick();
    w.finish();
    w.advance(10);
    await tick();
    await settle(env, () => w.state.current?.phase === 'fixing');
    w.advance(125);
    await tick();
    expect(w.prs.get(3)?.labels.has('train-ejected')).toBe(true);
    expect(members(w)).toEqual([1, 2, 4]);
  });

  test('a lead ejects by hand; a lead aborts and the members keep ready', async () => {
    const { w, tick, cutter } = setup();
    four(w);
    await tick();
    await cutter.eject(2);
    expect(members(w)).toEqual([1, 3, 4]);
    await cutter.abort();
    expect(w.train).toBeUndefined();
    for (const n of [1, 3, 4]) expect(w.prs.get(n)?.labels.has('ready')).toBe(true);
  });
});

describe('landing', () => {
  test('green tells the leads once; land merges with a merge commit named for the members; heads must be unchanged', async () => {
    const { w, tick, cutter } = setup();
    four(w);
    await tick();
    w.finish();
    w.advance(10);
    await tick();
    await tick();
    expect(w.sent.filter(s => s.kind === 'action')).toHaveLength(1);
    expect(w.sent[0]?.message).toContain('bun scripts/train/train.ts land');
    await cutter.land();
    expect(w.merged).toEqual(['chore(train): land train 1 (#1 #2 #3 #4)']);
  });

  test('a member that moved after green refuses the merge', async () => {
    const { w, tick, cutter } = setup();
    four(w);
    await tick();
    w.finish();
    await tick();
    (w.prs.get(2) as { headSha: string }).headSha = 'ab2e0de3';
    await cutter.land();
    expect(w.merged).toEqual([]);
  });

  test('land.auto merges a green train itself', async () => {
    const { w, tick } = setup({ land: { auto: true } });
    four(w);
    await tick();
    w.finish();
    w.advance(10);
    await tick();
    expect(w.merged).toHaveLength(1);
  });

  test('post-land: the branch is deleted only once every member reads MERGED; 15 min of waiting comments and alarms', async () => {
    const { w, tick, cutter } = setup();
    w.autoMarkMerged = false;
    four(w);
    await tick();
    w.finish();
    await tick();
    await cutter.land();
    w.advance(5);
    await tick();
    expect(w.deletedBranches).toEqual([]);
    expect(w.train).toBeUndefined();
    w.advance(11);
    await tick();
    expect(w.comments.get(1)?.at(-1)).toContain('does not read MERGED');
    expect(lastLine(w.comments.get(1)?.at(-1))).toBe('Next: `bun scripts/train/train.ts status --pr 1`');
    expect(w.sent.some(s => s.kind === 'blocker' && s.message.includes('does not read MERGED'))).toBe(true);
    for (const n of [1, 2, 3, 4]) (w.prs.get(n) as { state: string }).state = 'MERGED';
    w.advance(10);
    await tick();
    expect(w.deletedBranches).toContain('train/1');
    expect(w.writes).toContain('git.ff');
    expect(w.state.landing).toBeUndefined();
  });

  test('no new train is cut while the last one is still being checked as landed', async () => {
    const { w, tick, cutter } = setup();
    w.autoMarkMerged = false;
    four(w);
    await tick();
    w.finish();
    await tick();
    await cutter.land();
    for (const n of [5, 6, 7, 8]) w.ready(n);
    await tick();
    expect([...w.trains.values()].filter(t => t.state === 'OPEN')).toHaveLength(0);
  });
});

describe('the account, the leads and the board', () => {
  test('a gh login that is not kirinnee refuses, writes nothing to GitHub, and asks the owner once', async () => {
    const { w, tick } = setup();
    four(w);
    w.viewer = 'someone-else';
    await expect(tick()).rejects.toBeInstanceOf(WrongAccount);
    expect(w.writes.filter(x => x.startsWith('gh.') || x.startsWith('git.'))).toEqual([]);
    expect(w.agenda).toHaveLength(1);
    await expect(tick()).rejects.toBeInstanceOf(WrongAccount);
    expect(w.agenda).toHaveLength(1);
  });

  test('the first lead that accepts gets the message; if all are down the owner agenda is the only path', async () => {
    const { w, tick } = setup();
    four(w);
    await tick();
    w.leadsDown.add('lizzette');
    w.finish();
    w.advance(10);
    await tick();
    expect(w.sent.map(s => s.lead)).toEqual(['joslynn']);
    w.leadsDown.add('joslynn');
    const second = setup();
    four(second.w);
    second.w.leadsDown.add('lizzette').add('joslynn');
    await second.tick();
    second.w.finish();
    second.w.advance(10);
    await second.tick();
    expect(second.w.sent).toEqual([]);
    expect(second.w.agenda.length).toBeGreaterThan(0);
  });

  test('the board line: one line, local time, written on transitions only', async () => {
    const { w, tick } = setup({ board: { task: 'F77' } });
    four(w);
    await tick();
    expect(w.boardLines.at(-1)).toBe('train 1: 4 PRs, testing, ETA 12:40 PM');
    await tick();
    await tick();
    expect(w.boardLines).toHaveLength(1);
    w.finish();
    w.advance(10);
    await tick();
    expect(w.boardLines.at(-1)).toBe('train 1: 4 PRs, green: waiting for a lead to merge');
  });

  test('a lost cache is rebuilt from the train PR and its manifest commit', async () => {
    const { w, tick } = setup();
    four(w);
    await tick();
    w.state = { ...w.state, current: undefined, lastN: 0 };
    w.advance(10);
    await tick();
    expect([...w.trains.values()]).toHaveLength(1);
    expect(w.state.current?.members.map(m => m.pr)).toEqual([1, 2, 3, 4]);
  });
});

describe('alarms', () => {
  test('one alarm per breach, repeated only after another full threshold', async () => {
    const { w, tick } = setup();
    w.hold = true;
    w.ready(1, { waited: 0 });
    for (let i = 0; i < 17; i++) {
      w.advance(10);
      await tick();
    }
    expect(w.sent.filter(s => s.message.includes('eligible PR'))).toHaveLength(0); // 170 min
    w.advance(20);
    await tick();
    expect(w.sent.filter(s => s.message.includes('eligible PR'))).toHaveLength(1);
    for (let i = 0; i < 10; i++) {
      w.advance(10);
      await tick();
    }
    expect(w.sent.filter(s => s.message.includes('eligible PR'))).toHaveLength(1);
    for (let i = 0; i < 9; i++) {
      w.advance(10);
      await tick();
    }
    expect(w.sent.filter(s => s.message.includes('eligible PR'))).toHaveLength(2);
  });

  test('a green train nobody merged alarms after an hour; a train whose checks never started alarms after 15 minutes', async () => {
    const { w, tick } = setup();
    four(w);
    await tick();
    w.train && (w.train.ci = 'none');
    w.advance(16);
    await tick();
    expect(w.sent.some(s => s.message.includes('has started no checks'))).toBe(true);
    w.finish();
    w.advance(10);
    await tick();
    w.advance(61);
    await tick();
    expect(w.sent.some(s => s.message.includes('green and unmerged'))).toBe(true);
  });

  test('three failed ticks tell the leads; the third only', async () => {
    const { w, cutter } = setup();
    await cutter.failedTick();
    await cutter.failedTick();
    expect(w.sent).toEqual([]);
    await cutter.failedTick();
    expect(w.sent).toHaveLength(1);
  });
});

describe('status and dry run', () => {
  test('status --pr is one line a dumb agent can act on', async () => {
    const { w, cutter } = setup();
    w.ready(1);
    w.ready(2);
    w.pr(7);
    expect(await cutter.status(1)).toEqual(['waiting: 2 of 4 ready, next cut by 1:50 PM']);
    expect(await cutter.status(7)).toEqual(['not ready: run task ci:prove, push, then: task pr:ready 7']);
    w.pr(8, { baseRef: 'main' }).labels.add('ready');
    expect((await cutter.status(8))[0]).toContain('its base is main');
  });

  test('status --pr of a member names the train', async () => {
    const { w, tick, cutter } = setup();
    four(w);
    await tick();
    expect((await cutter.status(2))[0]).toBe(`in train 1 (4 PRs, testing, ETA 12:40 PM): ${w.state.current?.prUrl}`);
  });

  test('--dry-run prints the plan and writes nothing', async () => {
    const w = new World();
    four(w);
    const cutter = new Cutter(loadConfig(), dryRun(w.ports()));
    await cutter.tick();
    expect(w.writes.filter(x => x !== 'git.fetch')).toEqual([]);
    expect(w.trains.size).toBe(0);
    expect(w.logs.some(l => l.startsWith('would: open PR train/1'))).toBe(true);
    expect(w.comments.size).toBe(0);
  });

  test('every comment the cutter wrote ends with exactly one command', async () => {
    const env = setup();
    const { w, tick } = env;
    four(w);
    w.prs.get(3)!.breaks = ['packages/plugins/p3/tests/unit/a.test.ts'];
    w.ready(6, { conflicts: new Set([1]), waited: 60 });
    await tick();
    await settle(env, () => w.train?.ci === 'success');
    const all = [...w.comments.values()].flat();
    expect(all.length).toBeGreaterThan(3);
    for (const text of all) expect(lastLine(text)).toMatch(/^Next: `[^`]+`$/);
  });
});

describe('what a probe is allowed to prove', () => {
  const file = 'packages/plugins/shared/tests/unit/a.test.ts';
  /** Five ready PRs; 2 and 3 share a package, so attribution cannot name one owner and the search bisects. */
  function shared(env: Env, breaker: number[]): void {
    for (const n of [1, 2, 3, 4, 5]) env.w.ready(n, { waited: 100 - n });
    for (const n of [2, 3]) {
      const pr = env.w.prs.get(n) as NonNullable<ReturnType<typeof env.w.prs.get>>;
      pr.plugins = [`packages/plugins/p${n}`, 'packages/plugins/shared'];
      if (breaker.includes(n)) pr.breaks = [file];
    }
  }

  test('a member that ADDS the only failing file is the culprit; the bare base is NOT red', async () => {
    const env = setup();
    const { w, tick } = env;
    shared(env, [3]);
    w.adds.set(file, 3);
    await tick();
    await settle(env, () => w.prs.get(3)?.labels.has('train-ejected') === true);
    // base: nothing it was asked about exists (the workflow exits 3) → green; prefix 2: still absent → green; prefix 3: fails.
    expect([...w.runs.values()].map(run => run.result)).toEqual(['green', 'green', 'red']);
    expect([...w.runs.values()][0]?.conclusion).toBe('failure');
    expect(w.sent.some(s => s.message.includes('bare base'))).toBe(false);
    expect(members(w)).toEqual([1, 2, 4, 5]);
  });

  test('a probe whose tests were all skipped proves nothing: it is run again, then the train waits for a lead', async () => {
    const env = setup();
    const { w, tick } = env;
    shared(env, [3]);
    w.skipFiles.add(file);
    await tick();
    await settle(env, () => w.state.current?.phase === 'inconclusive');
    // Three dispatches of the SAME probe (the base), each its own run; the search never moved on, nobody was blamed.
    expect([...w.runs.values()].map(run => run.label)).toEqual([
      expect.stringMatching(/-p0-unit-a1$/),
      expect.stringMatching(/-p0-unit-a2$/),
      expect.stringMatching(/-p0-unit-a3$/),
    ]);
    expect([...w.runs.values()].every(run => run.result === 'unobserved')).toBe(true);
    expect(w.writes.some(x => x.startsWith('git.probe'))).toBe(false);
    expect(w.sent.some(s => s.kind === 'blocker' && s.message.includes('could not tell'))).toBe(true);
    for (const n of [1, 2, 3, 4, 5]) expect(w.prs.get(n)?.labels.has('train-ejected')).toBe(false);
    // And it stays put: more ticks dispatch nothing.
    const before = w.runs.size;
    for (let i = 0; i < 3; i++) {
      w.advance(10);
      await tick();
    }
    expect(w.runs.size).toBe(before);
    expect(w.state.current?.phase).toBe('inconclusive');
  });

  test('a probe that keeps dying on infrastructure is not redispatched without end', async () => {
    const env = setup();
    const { w, tick } = env;
    shared(env, [3]);
    w.infraProbes = 100;
    await tick();
    await settle(env, () => w.state.current?.phase === 'inconclusive');
    expect(w.runs.size).toBe(loadConfig().onRed.probeAttempts);
    expect(w.sent.some(s => s.kind === 'blocker' && s.message.includes('could not tell'))).toBe(true);
  });

  test('one infrastructure death is run again and the search then goes on as if it had not happened', async () => {
    const env = setup();
    const { w, tick } = env;
    shared(env, [3]);
    w.infraProbes = 1;
    await tick();
    await settle(env, () => w.prs.get(3)?.labels.has('train-ejected') === true);
    expect([...w.runs.values()][0]?.result).toBe('infra');
    expect([...w.runs.values()][1]?.label).toMatch(/-p0-unit-a2$/);
    expect(w.state.current?.phase).not.toBe('inconclusive');
  });
});
