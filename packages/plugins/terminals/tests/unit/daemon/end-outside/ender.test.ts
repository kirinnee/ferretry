import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import should from 'should';
import { agentScopeName, FLEET_SLICE, ferretSliceName } from '../../../../daemon/lib/cgroups/scope.ts';
import { endListed, type EnderDeps, type ListedProcess } from '../../../../daemon/lib/end-outside/ender.ts';
import type { WhoseContext } from '../../../../daemon/lib/end-outside/whose.ts';
import { type FakeProc, mutableSource, SELF_UID } from './fixture.ts';

const slice = (id: string) =>
  `/user.slice/user-4001.slice/user@4001.service/app.slice/${FLEET_SLICE}/${ferretSliceName(id)}`;
const MANAGER = '/user.slice/user-4001.slice/user@4001.service/init.scope';

const base: readonly FakeProc[] = [
  { pid: 1, ppid: 0, comm: 'init', cgroup: '/init.scope', uid: 0, exe: '/sbin/init' },
  { pid: 90, ppid: 1, comm: 'mgr', cgroup: MANAGER, exe: '/lib/manager' },
  {
    pid: 3000,
    ppid: 90,
    comm: 'daemon',
    cgroup: '/user.slice/user@4001.service/app.slice/ferretry.service',
    exe: '/opt/x/bin/fyd',
  },
];

const whoseContext: WhoseContext = {
  stateOf: async id => (id === 'gone-ferret' ? 'ended' : id === 'b2' || id === 'b3' ? 'running' : undefined),
};

/** A tmux OUTSIDE every ferret's slice: the parent of a ferret's own pane, so that pane is read as the ferret's. */
const TMUX: FakeProc = {
  pid: 80,
  ppid: 1,
  comm: 'tmux: server',
  cgroup: '/user.slice/keeper.scope',
  exe: '/usr/bin/tmux',
};
const harnessGroup = (ferret: string) => `${slice(ferret)}/${agentScopeName(ferret, 'n1')}`;

const sleeper = (pid: number, cgroup: string): FakeProc => ({
  pid,
  ppid: 90,
  comm: 'sleep',
  cgroup,
  exe: '/usr/bin/sleep',
  start: `${pid}1`,
});
const leftOver = (pid: number): ListedProcess => ({
  id: `p${pid}`,
  pid,
  start: `${pid}1`,
  program: 'sleep',
  cgroup: slice('gone-ferret'),
  whose: 'left-over',
  means: 'left-over',
  ferret: 'gone-ferret',
});

function rig(
  extra: readonly FakeProc[],
  options: {
    readonly ignoresTerm?: boolean;
    readonly onTerminate?: (pid: number) => void;
    readonly stop?: boolean;
    readonly throws?: boolean;
    readonly whose?: () => WhoseContext;
    /** Each call advances the clock by this many ms (default 1000: no table is ever reused). */
    readonly tick?: number;
  } = {},
) {
  const world = mutableSource([...base, ...extra]);
  const signals: number[] = [];
  const stops: { readonly ferret: string; readonly launch: string; readonly confirmed: boolean }[] = [];
  let slept = 0;
  let clock = 0;
  let whoseAsked = 0;
  const deps: EnderDeps = {
    source: world.source,
    neverContext: () => ({
      selfUid: SELF_UID,
      self: [
        { pid: 3000, start: '3000000' },
        { pid: 90, start: '900000' },
      ],
    }),
    whoseContext: () => {
      whoseAsked += 1;
      return options.whose?.() ?? whoseContext;
    },
    nowMs: () => {
      clock += options.tick ?? 1_000;
      return clock;
    },
    caller: 'a1',
    terminate: pid => {
      signals.push(pid);
      options.onTerminate?.(pid);
      if (options.throws === true) throw new Error('refused');
      if (options.ignoresTerm !== true) world.remove(pid);
    },
    stopFerret: async (ferret, only) => {
      stops.push({ ferret, launch: only.launch, confirmed: await only.confirm() });
      if (options.stop === true) world.remove(900);
      return options.stop ?? false;
    },
    sleep: async ms => {
      slept += ms;
    },
  };
  return { world, deps, signals, stops, slept: () => slept, whoseAsked: () => whoseAsked };
}

describe('ender: the end is seen, not assumed', () => {
  it('one TERM, then the number is seen gone: ended', async () => {
    const { deps, signals } = rig([sleeper(910, slice('gone-ferret'))]);
    should(await endListed([leftOver(910)], deps)).eql([{ id: 'p910', result: 'ended' }]);
    should(signals).eql([910]);
  });

  it('a process that ignores TERM stays: left still-running after two seconds of looking, and never a second signal', async () => {
    const { deps, signals, slept } = rig([sleeper(911, slice('gone-ferret'))], { ignoresTerm: true });
    should(await endListed([leftOver(911)], deps)).eql([{ id: 'p911', result: 'left', why: 'still-running' }]);
    should(signals).eql([911]);
    should(slept()).aboveOrEqual(1_900).and.belowOrEqual(2_100);
  });

  it('the ender knows no KILL: there is no such signal in its text or its seams', () => {
    const text = readFileSync(new URL('../../../../daemon/lib/end-outside/ender.ts', import.meta.url), 'utf8');
    should(text).not.match(/SIGKILL|kill\(|-9/u);
  });
});

describe('ender: judged again before EVERY signal', () => {
  it('a process that BECAME a daemon after the first signal is left, and not signalled', async () => {
    let handle: ReturnType<typeof rig> | undefined;
    const world = rig([sleeper(920, slice('gone-ferret')), sleeper(921, slice('gone-ferret'))], {
      onTerminate: pid => {
        if (pid === 920)
          handle?.world.replace({ ...sleeper(921, slice('gone-ferret')), exe: '/opt/new/bin/.fyd-wrapped' });
      },
    });
    handle = world;
    should(await endListed([leftOver(920), leftOver(921)], world.deps)).eql([
      { id: 'p920', result: 'ended' },
      { id: 'p921', result: 'left', why: 'never-list' },
    ]);
    should(world.signals).eql([920]);
  });

  it('a number used again by another process (another start) is changed and never signalled', async () => {
    const { deps, signals } = rig([{ ...sleeper(930, slice('gone-ferret')), start: '99999' }]);
    should(await endListed([leftOver(930)], deps)).eql([{ id: 'p930', result: 'changed' }]);
    should(signals).eql([]);
  });

  it('a number that is gone is gone, and nothing is signalled', async () => {
    const { deps, signals } = rig([]);
    should(await endListed([leftOver(931)], deps)).eql([{ id: 'p931', result: 'gone' }]);
    should(signals).eql([]);
  });

  it('the same number and start but another program, or another group: changed', async () => {
    const { deps, signals } = rig([
      { ...sleeper(940, slice('gone-ferret')), exe: '/usr/bin/other' },
      sleeper(941, '/user.slice/other.scope'),
    ]);
    should(await endListed([leftOver(940), leftOver(941)], deps)).eql([
      { id: 'p940', result: 'changed' },
      { id: 'p941', result: 'changed' },
    ]);
    should(signals).eql([]);
  });

  it("a process under Ferretry's own tmux, outside every ferret slice (tmux pulled a pane out), is left unproved and never signalled", async () => {
    const APP = '/user.slice/user-4001.slice/user@4001.service/app.slice';
    const procs: FakeProc[] = [
      { pid: 80, ppid: 1, comm: 'tmux: server', cgroup: `${APP}/ferretry-tmux-ab12.scope`, exe: '/usr/bin/tmux' },
      {
        pid: 951,
        ppid: 80,
        comm: 'claude',
        cgroup: `${APP}/tmux-spawn-5d1c.scope`,
        exe: '/usr/bin/claude',
        start: '9511',
      },
    ];
    const { deps, signals } = rig(procs);
    const listed: ListedProcess = {
      id: 'p951',
      pid: 951,
      start: '9511',
      program: 'claude',
      cgroup: `${APP}/tmux-spawn-5d1c.scope`,
      whose: 'unclear',
      means: 'unclear',
    };
    should(await endListed([listed], deps)).eql([{ id: 'p951', result: 'left', why: 'unproved' }]);
    should(signals).eql([]);
  });

  it('whose changed since the card (left-over, but that ferret runs again): changed', async () => {
    const terminalGroup = `${slice('b2')}/${agentScopeName('b2', 'ta1b2c3d4')}`;
    const { deps, signals } = rig([sleeper(942, terminalGroup)]);
    should(await endListed([{ ...leftOver(942), cgroup: terminalGroup, ferret: 'b2' }], deps)).eql([
      { id: 'p942', result: 'changed' },
    ]);
    should(signals).eql([]);
  });

  it("a process in a RUNNING ferret's slice that nothing can place is never signalled: left unproved", async () => {
    const { deps, signals } = rig([sleeper(943, slice('b2'))]);
    should(
      await endListed(
        [{ ...leftOver(943), cgroup: slice('b2'), whose: 'ferret', means: 'ferret-terminal', ferret: 'b2' }],
        deps,
      ),
    ).eql([{ id: 'p943', result: 'left', why: 'unproved' }]);
    should(signals).eql([]);
  });

  it("a process that moved into the asking ferret's own group is not outside: changed", async () => {
    const { deps, signals } = rig([sleeper(943, slice('a1'))]);
    should(await endListed([{ ...leftOver(943), cgroup: slice('a1') }], deps)).eql([{ id: 'p943', result: 'changed' }]);
    should(signals).eql([]);
  });

  it('a protected process listed by mistake is left never-list and not signalled', async () => {
    const { deps, signals } = rig([
      {
        pid: 950,
        ppid: 90,
        cgroup: '/user.slice/loose.scope',
        exe: '/nix/store/h-fyd/bin/.fyd-wrapped',
        start: '9501',
      },
    ]);
    const row: ListedProcess = { ...leftOver(950), program: 'fyd', cgroup: '/user.slice/loose.scope' };
    should(await endListed([row], deps)).eql([{ id: 'p950', result: 'left', why: 'never-list' }]);
    should(signals).eql([]);
  });
});

describe('ender: a whole ferret is an ordinary stop, never a signal', () => {
  const harness: FakeProc = {
    pid: 900,
    ppid: 80,
    comm: 'claude',
    cgroup: harnessGroup('b2'),
    exe: '/usr/bin/claude',
    start: '9001',
  };
  const row: ListedProcess = {
    id: 'p900',
    pid: 900,
    start: '9001',
    program: 'claude',
    cgroup: harnessGroup('b2'),
    whose: 'ferret',
    means: 'ends-ferret',
    ferret: 'b2',
    launch: 'launch-7',
  };

  it('the ferret is stopped ONLY in the launch the card saw, with the number still being there as the confirm; no signal is sent', async () => {
    const { deps, signals, stops } = rig([TMUX, harness], { stop: true });
    should(await endListed([row], deps)).eql([{ id: 'p900', result: 'ended' }]);
    should(stops).eql([{ ferret: 'b2', launch: 'launch-7', confirmed: true }]);
    should(signals).eql([]);
  });

  it('a row that means a whole ferret but carries no launch is left, and never falls through to a signal', async () => {
    const { deps, signals, stops } = rig([TMUX, harness], { stop: true });
    should(await endListed([{ ...row, launch: undefined }], deps)).eql([
      { id: 'p900', result: 'left', why: 'not-covered' },
    ]);
    should(stops).eql([]);
    should(signals).eql([]);
  });

  it('a row that means a whole ferret but whose ferret no longer matches is changed, and nothing is stopped', async () => {
    const { deps, signals, stops } = rig([TMUX, harness], { stop: true });
    should(await endListed([{ ...row, ferret: undefined }], deps)).eql([{ id: 'p900', result: 'changed' }]);
    should(stops).eql([]);
    should(signals).eql([]);
  });

  it('a stop that was REFUSED did not ask anything to end: not-covered, never "still running"', async () => {
    const { deps, signals } = rig([TMUX, harness], { stop: false });
    should(await endListed([row], deps)).eql([{ id: 'p900', result: 'left', why: 'not-covered' }]);
    should(signals).eql([]);
  });
});

describe('ender: a signal that fails', () => {
  it('the number left a moment ago: gone', async () => {
    const { deps, world } = rig([sleeper(960, slice('gone-ferret'))], { throws: true, onTerminate: pid => void pid });
    const outcome = endListed([leftOver(960)], {
      ...deps,
      terminate: pid => {
        world.remove(pid);
        throw new Error('no such process');
      },
    });
    should(await outcome).eql([{ id: 'p960', result: 'gone' }]);
  });

  it('it is still there but not ours to signal: left not-covered', async () => {
    const { deps } = rig([sleeper(961, slice('gone-ferret'))], { throws: true });
    should(await endListed([leftOver(961)], deps)).eql([{ id: 'p961', result: 'left', why: 'not-covered' }]);
  });
});

describe('ender: a read that FAILS is never taken for gone', () => {
  it("EMFILE reading the daemon's own number: no table, nothing is signalled, the row is unproved", async () => {
    const { deps, signals, world } = rig([sleeper(970, slice('gone-ferret'))]);
    world.fail(3000, 'EMFILE');
    should(await endListed([leftOver(970)], deps)).eql([{ id: 'p970', result: 'left', why: 'unproved' }]);
    should(signals).eql([]);
  });

  it('EMFILE while looking: the row is unproved, not ended', async () => {
    let handle: ReturnType<typeof rig> | undefined;
    const made = rig([sleeper(971, slice('gone-ferret'))], {
      ignoresTerm: true,
      onTerminate: pid => handle?.world.fail(pid, 'EMFILE'),
    });
    handle = made;
    should(await endListed([leftOver(971)], made.deps)).eql([{ id: 'p971', result: 'left', why: 'unproved' }]);
    should(made.signals).eql([971]);
  });
});

describe('ender: the looks add up to one', () => {
  it('fifty rows that ignore TERM take two seconds in all, not a hundred', async () => {
    const pids = Array.from({ length: 50 }, (_, index) => 1000 + index);
    const { deps, signals, slept } = rig(
      pids.map(pid => sleeper(pid, slice('gone-ferret'))),
      { ignoresTerm: true },
    );
    const outcomes = await endListed(pids.map(leftOver), deps);
    should(signals).eql(pids);
    should(outcomes.every(outcome => outcome.result === 'left' && outcome.why === 'still-running')).be.true();
    should(slept()).aboveOrEqual(1_900).and.belowOrEqual(2_100);
  });

  it('rows that end at once need no waiting at all', async () => {
    const pids = [1100, 1101, 1102];
    const { deps, slept } = rig(pids.map(pid => sleeper(pid, slice('gone-ferret'))));
    const outcomes = await endListed(pids.map(leftOver), deps);
    should(outcomes.map(outcome => outcome.result)).eql(['ended', 'ended', 'ended']);
    should(slept()).equal(0);
  });
});

describe('ender: the last read of exactly this number comes right before the signal', () => {
  it('a number used again AFTER the table was read but before the signal is changed and not signalled', async () => {
    const { deps, signals, world } = rig([sleeper(980, slice('gone-ferret'))]);
    // open 1 of the number is the table read, open 2 is the last read before the signal
    world.onOpen(980, 2, () => world.replace({ ...sleeper(980, slice('gone-ferret')), start: '77777' }));
    should(await endListed([leftOver(980)], deps)).eql([{ id: 'p980', result: 'changed' }]);
    should(signals).eql([]);
  });

  it('a number that left in that gap is gone', async () => {
    const { deps, signals, world } = rig([sleeper(981, slice('gone-ferret'))]);
    world.onOpen(981, 2, () => world.remove(981));
    should(await endListed([leftOver(981)], deps)).eql([{ id: 'p981', result: 'gone' }]);
    should(signals).eql([]);
  });
});

describe('ender: whose is asked again for each row, and the table may serve rows younger than 250 ms', () => {
  const rows = [1200, 1201, 1202];

  it('the registry is asked once per row', async () => {
    const { deps, whoseAsked } = rig(rows.map(pid => sleeper(pid, slice('gone-ferret'))));
    await endListed(rows.map(leftOver), deps);
    should(whoseAsked()).equal(3);
  });

  it('a registry read that fails leaves THAT row unproved and signals nothing for it', async () => {
    let calls = 0;
    const { deps, signals } = rig(
      rows.map(pid => sleeper(pid, slice('gone-ferret'))),
      {
        whose: () => {
          calls += 1;
          if (calls === 2) throw new Error('the registry could not be read');
          return whoseContext;
        },
      },
    );
    should(
      (await endListed(rows.map(leftOver), deps)).map(outcome =>
        outcome.result === 'left' ? outcome.why : outcome.result,
      ),
    ).eql(['ended', 'unproved', 'ended']);
    should(signals).eql([1200, 1202]);
  });

  it('with the clock standing still one table serves every row; the last read of each number is still its own', async () => {
    let lists = 0;
    const { deps, world } = rig(
      rows.map(pid => sleeper(pid, slice('gone-ferret'))),
      { tick: 10 },
    );
    const source = deps.source;
    const counted = {
      ...deps,
      source: {
        open: source.open,
        list: async () => {
          lists += 1;
          return await source.list();
        },
      },
    };
    should((await endListed(rows.map(leftOver), counted)).map(outcome => outcome.result)).eql([
      'ended',
      'ended',
      'ended',
    ]);
    should(lists).equal(1);
    should(world).not.be.undefined();
  });

  it('a table older than 250 ms is read again for the next row', async () => {
    let lists = 0;
    const { deps } = rig(
      rows.map(pid => sleeper(pid, slice('gone-ferret'))),
      { tick: 300 },
    );
    const source = deps.source;
    const counted = {
      ...deps,
      source: {
        open: source.open,
        list: async () => {
          lists += 1;
          return await source.list();
        },
      },
    };
    await endListed(rows.map(leftOver), counted);
    should(lists).equal(3);
  });

  it('a process that changed inside the 250 ms is still caught by the last read before its signal', async () => {
    const { deps, signals, world } = rig([sleeper(1210, slice('gone-ferret')), sleeper(1211, slice('gone-ferret'))], {
      tick: 10,
    });
    // row 1210 is signalled; while it ends, 1211 is replaced by a program that is now a daemon (the table is still the old one)
    const terminate = deps.terminate;
    const rigged = {
      ...deps,
      terminate: (pid: number) => {
        terminate(pid);
        if (pid === 1210) world.replace({ ...sleeper(1211, slice('gone-ferret')), exe: '/opt/new/bin/.fyd-wrapped' });
      },
    };
    should(await endListed([leftOver(1210), leftOver(1211)], rigged)).eql([
      { id: 'p1210', result: 'ended' },
      { id: 'p1211', result: 'changed' },
    ]);
    should(signals).eql([1210]);
  });
});

describe('ender: the last read is the last thing before the signal', () => {
  it('a registry answer that is slow while the number changes hands: changed, nothing signalled', async () => {
    let handle: ReturnType<typeof rig> | undefined;
    const slow: WhoseContext = {
      stateOf: async id => {
        // the slow answer: while it is awaited, the number is used again by another process
        handle?.world.replace({ ...sleeper(1400, slice('gone-ferret')), start: '88888' });
        await Promise.resolve();
        return id === 'gone-ferret' ? 'ended' : undefined;
      },
    };
    const made = rig([sleeper(1400, slice('gone-ferret'))], { whose: () => slow });
    handle = made;
    should(await endListed([leftOver(1400)], made.deps)).eql([{ id: 'p1400', result: 'changed' }]);
    should(made.signals).eql([]);
  });
});

describe('ender: a clock set back never keeps one table for the whole call', () => {
  it('a negative age is stale: every row reads the table again', async () => {
    let lists = 0;
    let clock = 10_000;
    const rows = [1300, 1301, 1302];
    const { deps } = rig(rows.map(pid => sleeper(pid, slice('gone-ferret'))));
    const source = deps.source;
    const counted = {
      ...deps,
      source: {
        open: source.open,
        list: async () => {
          lists += 1;
          return await source.list();
        },
      },
      nowMs: () => (clock -= 100),
    };
    await endListed(rows.map(leftOver), counted);
    should(lists).equal(3);
  });
});

describe('ender: permit is asked right before each signal', () => {
  it('a permit that turns false between two rows leaves that row and the rest not-covered, signalling nothing more', async () => {
    const rows = [1500, 1501, 1502];
    const made = rig(rows.map(pid => sleeper(pid, slice('gone-ferret'))));
    let asked = 0;
    const deps = {
      ...made.deps,
      permit: () => {
        asked += 1;
        return asked <= 1;
      },
    };
    const outcomes = await endListed(rows.map(leftOver), deps);
    should(made.signals).eql([1500]);
    should(outcomes.map(outcome => [outcome.id, outcome.result])).eql([
      ['p1500', 'ended'],
      ['p1501', 'left'],
      ['p1502', 'left'],
    ]);
    should(outcomes[1]).containEql({ why: 'not-covered' });
  });

  it('with no permit the rows end as ever', async () => {
    const rows = [1510];
    const made = rig(rows.map(pid => sleeper(pid, slice('gone-ferret'))));
    should((await endListed(rows.map(leftOver), made.deps))[0]?.result).equal('ended');
  });
});

describe('ender: the stop of a whole ferret under a pass, and one bound for all the stops', () => {
  const harness = (pid: number, ferret: string): FakeProc => ({
    pid,
    ppid: 80,
    comm: 'claude',
    cgroup: harnessGroup(ferret),
    exe: '/usr/bin/claude',
    start: `${pid}1`,
  });
  const rowOf = (pid: number, ferret: string): ListedProcess => ({
    id: `p${pid}`,
    pid,
    start: `${pid}1`,
    program: 'claude',
    cgroup: harnessGroup(ferret),
    whose: 'ferret',
    means: 'ends-ferret',
    ferret,
    launch: `launch-${pid}`,
  });

  it('the stop waits in a queue and acts LATER: a pass taken back meanwhile makes confirm say no, and the ferret lives', async () => {
    const made = rig([TMUX, harness(900, 'b2')]);
    let permitted = true;
    const queued: (() => Promise<void>)[] = [];
    const deps: EnderDeps = {
      ...made.deps,
      permit: () => permitted,
      stopFerret: async (_ferret, only) => {
        // the ferret's own queue: the stop acts after everything that was ahead of it
        await new Promise<void>(resolve => queued.push(async () => resolve()));
        if (!(await only.confirm())) return false;
        made.world.remove(900);
        return true;
      },
    };
    const running = endListed([rowOf(900, 'b2')], deps);
    await new Promise(resolve => setTimeout(resolve, 5));
    permitted = false; // taken back while the stop stands in the queue
    for (const release of queued) await release();
    should(await running).eql([{ id: 'p900', result: 'left', why: 'not-covered' }]);
  });

  it('ONE bound for all the stops of a request: the second stop is asked but not waited for once the budget is spent', async () => {
    const made = rig([TMUX, harness(900, 'b2'), harness(901, 'b3')]);
    const waits: number[] = [];
    let asked = 0;
    const deps: EnderDeps = {
      ...made.deps,
      stopBudgetMs: 100,
      // a stop that never answers
      stopFerret: async () => {
        asked += 1;
        return await new Promise<boolean>(() => undefined);
      },
      sleep: async ms => {
        waits.push(ms);
        // the first wait uses the whole budget in real time
        if (waits.length === 1) await new Promise(resolve => setTimeout(resolve, 110));
      },
    };
    const outcomes = await endListed([rowOf(900, 'b2'), rowOf(901, 'b3')], { ...deps, pollMs: 1, lookMs: 1 });
    should(asked).equal(2);
    // the first row waited out the budget (about 100 ms), the second had nothing left to wait for
    should(waits[0]).be.belowOrEqual(100);
    should(waits[1]).equal(0);
    should(outcomes.map(outcome => (outcome.result === 'left' ? outcome.why : outcome.result))).eql([
      'still-running',
      'still-running',
    ]);
  });
});
