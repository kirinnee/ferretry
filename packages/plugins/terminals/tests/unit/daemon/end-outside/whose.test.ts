import { describe, it } from 'bun:test';
import should from 'should';
import {
  agentScopeName,
  BROWSER_SLICE,
  FLEET_SLICE,
  ferretSliceName,
  launchNonce,
  VOICE_SLICE,
} from '../../../../daemon/lib/cgroups/scope.ts';
import { type ProcFacts, type ProcTable, readProcTable } from '../../../../daemon/lib/end-outside/proc-facts.ts';
import {
  ferretOfCgroup,
  ferretStateOf,
  ferretsWithLivePane,
  whoseOf,
  type WhoseContext,
} from '../../../../daemon/lib/end-outside/whose.ts';
import { tmuxServerScopeName } from '../../../../daemon/lib/cgroups/tmux-server.ts';
import { type FakeProc, fakeSource } from './fixture.ts';

const facts = (cgroup: string | undefined, pid = 600): ProcFacts => ({
  pid,
  start: `${pid}1`,
  ppid: 50,
  comm: 'prog',
  state: 'S',
  cgroup,
  exe: undefined,
  uid: 4001,
});

const context: WhoseContext = {
  stateOf: async id =>
    id === 'gone-ferret' || id === 'gone-two'
      ? 'ended'
      : id === 'a1' || id === 'a10' || id === 'b2'
        ? 'running'
        : undefined,
};

const slice = (id: string) => `/user.slice/${FLEET_SLICE}/${ferretSliceName(id)}`;
const empty: ProcTable = new Map();
const whose = (f: ProcFacts, caller = 'a1', table: ProcTable = empty) => whoseOf(f, caller, context, table);

describe('whose: from the group and the registry, never guessed', () => {
  describe('a RUNNING ferret: what a process is to it is read from the table', () => {
    const OUTSIDE_TMUX: FakeProc = {
      pid: 50,
      ppid: 1,
      comm: 'tmux: server',
      cgroup: '/user.slice/keeper.scope',
      exe: '/usr/bin/tmux',
    };
    const harnessScope = `${slice('b2')}/${agentScopeName('b2', launchNonce())}`;
    const terminalScope = `${slice('b2')}/${agentScopeName('b2', `t${launchNonce()}`)}`;
    const procs: readonly FakeProc[] = [
      OUTSIDE_TMUX,
      // the pane: directly under a tmux that stands OUTSIDE the ferret's slice, in the harness scope
      { pid: 51, ppid: 50, comm: 'claude', cgroup: harnessScope, exe: '/usr/bin/claude' },
      // a program of the harness (its child) and a terminal's shell and its program
      { pid: 52, ppid: 51, comm: 'node', cgroup: harnessScope, exe: '/usr/bin/node' },
      { pid: 53, ppid: 50, comm: 'bash', cgroup: terminalScope, exe: '/bin/bash' },
      { pid: 54, ppid: 53, comm: 'vite', cgroup: terminalScope, exe: '/usr/bin/node' },
      // in the ferret's slice but in no harness or terminal scope: nothing can place it
      { pid: 55, ppid: 90, comm: 'strange', cgroup: slice('b2'), exe: '/usr/bin/strange' },
      // a tmux the ferret started itself, in its own slice: its child is NOT the pane
      { pid: 56, ppid: 90, comm: 'tmux', cgroup: harnessScope, exe: '/usr/bin/tmux' },
      { pid: 57, ppid: 56, comm: 'sh', cgroup: harnessScope, exe: '/bin/sh' },
    ];
    const read = async (pid: number) => {
      const table = await readProcTable(fakeSource(procs));
      return await whose(table.get(pid) as ProcFacts, 'a1', table);
    };

    it('its own pane (the process under a tmux outside its slice, in the harness scope) ends the whole ferret', async () => {
      should(await read(51)).eql({ kind: 'process', whose: 'ferret', means: 'ends-ferret', ferret: 'b2' });
    });

    it("a terminal scope's processes are programs of that ferret, never 'ends the whole ferret'", async () => {
      for (const pid of [53, 54])
        should(await read(pid)).eql({ kind: 'process', whose: 'ferret', means: 'ferret-terminal', ferret: 'b2' });
    });

    it('every other process of its HARNESS scope is unplaced: only the pane itself can be named', async () => {
      should(await read(52)).eql({ kind: 'unplaced', ferret: 'b2' });
    });

    it('a tmux the ferret started itself does not make its child the pane', async () => {
      should(await read(57)).eql({ kind: 'unplaced', ferret: 'b2' });
    });

    describe('the shapes a harness really launches in', () => {
      const own = `${slice('b2')}/${agentScopeName('b2', launchNonce())}`;
      const shell = `${slice('b2')}/${agentScopeName('b2', `t${launchNonce()}`)}`;
      const shapes = async (procs: readonly FakeProc[], pid: number) => {
        const table = await readProcTable(fakeSource([OUTSIDE_TMUX, ...procs]));
        return await whose(table.get(pid) as ProcFacts, 'a1', table);
      };
      const PANE = { kind: 'process', whose: 'ferret', means: 'ends-ferret', ferret: 'b2' };
      const UNPLACED = { kind: 'unplaced', ferret: 'b2' };

      it('Codex: tmux > sh script > app-server and TUI: only the shell is the pane, its children are refused', async () => {
        const codex: readonly FakeProc[] = [
          { pid: 60, ppid: 50, comm: 'sh', cgroup: own, exe: '/bin/sh' },
          { pid: 61, ppid: 60, comm: 'codex', cgroup: own, exe: '/usr/bin/codex' },
          { pid: 62, ppid: 60, comm: 'codex', cgroup: own, exe: '/usr/bin/codex' },
        ];
        should(await shapes(codex, 60)).eql(PANE);
        should(await shapes(codex, 61)).eql(UNPLACED);
        should(await shapes(codex, 62)).eql(UNPLACED);
      });

      it('an npm launcher: tmux > node > codex: only node is the pane', async () => {
        const npm: readonly FakeProc[] = [
          { pid: 70, ppid: 50, comm: 'node', cgroup: own, exe: '/usr/bin/node' },
          { pid: 71, ppid: 70, comm: 'codex', cgroup: own, exe: '/usr/bin/codex' },
        ];
        should(await shapes(npm, 70)).eql(PANE);
        should(await shapes(npm, 71)).eql(UNPLACED);
      });

      it('Claude directly under tmux is the pane, and its helper under it is refused', async () => {
        const claude: readonly FakeProc[] = [
          { pid: 80, ppid: 50, comm: 'claude', cgroup: own, exe: '/usr/bin/claude' },
          { pid: 81, ppid: 80, comm: 'node', cgroup: own, exe: '/usr/bin/node' },
        ];
        should(await shapes(claude, 80)).eql(PANE);
        should(await shapes(claude, 81)).eql(UNPLACED);
      });

      it('a dev server under a tool shell of the harness scope is refused; the same program in a terminal scope is a program of the ferret', async () => {
        const dev: readonly FakeProc[] = [
          { pid: 90, ppid: 50, comm: 'claude', cgroup: own, exe: '/usr/bin/claude' },
          { pid: 91, ppid: 90, comm: 'bash', cgroup: own, exe: '/bin/bash' },
          { pid: 92, ppid: 91, comm: 'vite', cgroup: own, exe: '/usr/bin/node' },
          { pid: 93, ppid: 50, comm: 'vite', cgroup: shell, exe: '/usr/bin/node' },
        ];
        should(await shapes(dev, 90)).eql(PANE);
        should(await shapes(dev, 91)).eql(UNPLACED);
        should(await shapes(dev, 92)).eql(UNPLACED);
        should(await shapes(dev, 93)).eql({ kind: 'process', whose: 'ferret', means: 'ferret-terminal', ferret: 'b2' });
      });
    });

    it('a process in its slice that no scope names cannot be placed: unplaced, never a guess', async () => {
      should(await read(55)).eql({ kind: 'unplaced', ferret: 'b2' });
    });

    it("the terminal number is only the card's words, from an optional seam", async () => {
      const table = await readProcTable(fakeSource(procs));
      const withNumber: WhoseContext = { ...context, terminalOf: async () => 3 };
      should(await whoseOf(table.get(54) as ProcFacts, 'a1', withNumber, table)).eql({
        kind: 'process',
        whose: 'ferret',
        means: 'ferret-terminal',
        ferret: 'b2',
        terminal: 3,
      });
    });
  });

  it("an ended ferret's leftover is left-over, and only because the registry says it ended", async () => {
    should(await whose(facts(slice('gone-ferret')))).eql({
      kind: 'process',
      whose: 'left-over',
      means: 'left-over',
      ferret: 'gone-ferret',
    });
    // A ferret the registry does not know is NOT left over: it is unclear.
    // ...but the row keeps the ferret's id, so the card can say whose group it stands in.
    should(await whose(facts(slice('never-heard-of')))).eql({
      kind: 'process',
      whose: 'unclear',
      means: 'unclear',
      ferret: 'never-heard-of',
    });
  });

  describe('a start that waits in the start line keeps its ferret unclear', () => {
    const terminalGroup = `${slice('gone-ferret')}/${agentScopeName('gone-ferret', 'ta1b2c3d4')}`;
    const read = async (holdsStart: WhoseContext['holdsStart']) =>
      await whoseOf(
        facts(terminalGroup, 610),
        'a1',
        { ...context, ...(holdsStart === undefined ? {} : { holdsStart }) },
        empty,
      );
    const UNCLEAR = { kind: 'process', whose: 'unclear', means: 'unclear', ferret: 'gone-ferret' };

    it('a Restart CLI that waits 11 minutes in the line: stopped for longer than ten minutes and still unclear', async () => {
      should(await read(async () => true)).eql(UNCLEAR);
    });

    it('a failed read, and no answer, are unclear too: never "no"', async () => {
      should(await read(async () => undefined)).eql(UNCLEAR);
      should(
        await read(async () => {
          throw new Error('unreadable');
        }),
      ).eql(UNCLEAR);
    });

    it('a line that holds nothing leaves it left over; a Ferrets without the read leaves only the ten minutes', async () => {
      const leftOver = { kind: 'process', whose: 'left-over', means: 'left-over', ferret: 'gone-ferret' };
      should(await read(async () => false)).eql(leftOver);
      should(await read(undefined)).eql(leftOver);
    });
  });

  it("the caller's own slice is not outside: ferret a1 is not a10, compared as one whole step", async () => {
    should(await whose(facts(slice('a1')))).eql({ kind: 'own-group' });
    // another ferret's slice (a10 is running, and nothing in this process names a scope): outside, but unplaced
    should(await whose(facts(slice('a10')))).eql({ kind: 'unplaced', ferret: 'a10' });
    should(ferretOfCgroup(slice('a10'))).equal('a10');
  });

  it("a process in a ferret's agent scope is that ferret's", () => {
    should(ferretOfCgroup(`${slice('b2')}/${agentScopeName('b2', 'n1')}`)).equal('b2');
  });

  it("a group with no ferret in it is the person's own; no group, or a shared slice, is unclear (counts as theirs)", async () => {
    should(await whose(facts('/user.slice/user-4001.slice/session-3.scope'))).eql({
      kind: 'process',
      whose: 'person',
      means: 'own',
    });
    should(await whose(facts(undefined))).eql({ kind: 'process', whose: 'unclear', means: 'unclear' });
    for (const shared of [FLEET_SLICE, BROWSER_SLICE, VOICE_SLICE])
      should(await whose(facts(`/user.slice/${shared}`))).eql({ kind: 'process', whose: 'unclear', means: 'unclear' });
  });

  it('a ferret started without its own slice stands in a tmux spawn scope: unclear, not "your own program"', async () => {
    should(await whose(facts('/user.slice/user-4001.slice/user@4001.service/tmux-spawn-5d1c.scope'))).eql({
      kind: 'process',
      whose: 'unclear',
      means: 'unclear',
    });
  });

  it('the real spelling of a ferret group: the dash of an id is written \\x2d', () => {
    const name = ferretSliceName('ab12cd34-5678ef90');
    should(name).match(/^[a-z_]+_fleet-ab12cd34\\x2d5678ef90\.slice$/u);
    should(ferretOfCgroup(`/user.slice/${FLEET_SLICE}/${name}`)).equal('ab12cd34-5678ef90');
  });

  it("a slice name that only looks alike (a prefix, a different spelling) is not a ferret's", () => {
    should(ferretOfCgroup('/user.slice/other-a1.slice')).be.undefined();
    should(ferretOfCgroup(`/user.slice/${ferretSliceName('a1')}x`)).be.undefined();
  });

  it('a registry read that fails is thrown, so the caller can leave the row unproved', async () => {
    const failing: WhoseContext = {
      stateOf: async () => {
        throw new Error('the registry could not be read');
      },
    };
    let caught = false;
    await whoseOf(facts(slice('b2')), 'a1', failing, empty).catch(() => (caught = true));
    should(caught).be.true();
  });
});

describe('whose: an "ended" ferret with a LIVE PANE is not left over', () => {
  const MANAGER_APP = '/user.slice/user@4001.service/app.slice';
  const harnessGroup = `${slice('gone-ferret')}/${agentScopeName('gone-ferret', 'n1')}`;
  const procs: readonly FakeProc[] = [
    { pid: 50, ppid: 1, comm: 'tmux: server', cgroup: '/user.slice/keeper.scope', exe: '/usr/bin/tmux' },
    { pid: 51, ppid: 50, comm: 'claude', cgroup: harnessGroup, exe: '/usr/bin/claude' },
    { pid: 52, ppid: 51, comm: 'node', cgroup: slice('gone-ferret'), exe: '/usr/bin/node' },
    // a true leftover: the service manager above it, no tmux anywhere above
    { pid: 60, ppid: 90, comm: 'sleep', cgroup: slice('gone-two'), exe: '/usr/bin/sleep' },
    { pid: 90, ppid: 1, comm: 'mgr', cgroup: `${MANAGER_APP}/mgr.service`, exe: '/lib/mgr' },
  ];

  it("the registry says ended, a harness scope has tmux above it: that ferret's whole slice is unclear, so no pass reaches it", async () => {
    const table = await readProcTable(fakeSource(procs));
    should([...ferretsWithLivePane(table)]).eql(['gone-ferret']);
    for (const pid of [51, 52]) {
      const process = table.get(pid) as ProcFacts;
      // alive by its live pane, whatever the registry says: the harness scope yields nothing but a refusal
      should(await whose(process, 'a1', table)).eql({ kind: 'unplaced', ferret: 'gone-ferret' });
    }
  });

  it('a true leftover (no tmux above) is still left-over', async () => {
    const table = await readProcTable(fakeSource(procs));
    should(await whose(table.get(60) as ProcFacts, 'a1', table)).eql({
      kind: 'process',
      whose: 'left-over',
      means: 'left-over',
      ferret: 'gone-two',
    });
  });

  it("a terminal's or a job's scope, named as the launch builder names it (real nonces), is not a harness pane", async () => {
    for (let index = 0; index < 100; index += 1) {
      const terminalScope = agentScopeName('gone-two', `t${launchNonce()}`);
      const table = await readProcTable(
        fakeSource([
          { pid: 50, ppid: 1, cgroup: '/user.slice/keeper.scope', exe: '/usr/bin/tmux' },
          { pid: 53, ppid: 50, cgroup: `${slice('gone-two')}/${terminalScope}`, exe: '/bin/sh' },
        ]),
      );
      should([...ferretsWithLivePane(table)]).eql([]);
    }
  });

  it('a tmux the ferret started ITSELF (in its own slice) says nothing about a live pane: its leftovers are left over', async () => {
    const own = `${slice('gone-two')}/${agentScopeName('gone-two', launchNonce())}`;
    const table = await readProcTable(
      fakeSource([
        { pid: 50, ppid: 90, comm: 'tmux', cgroup: own, exe: '/usr/bin/tmux' },
        { pid: 51, ppid: 50, comm: 'node', cgroup: own, exe: '/usr/bin/node' },
        {
          pid: 90,
          ppid: 1,
          comm: 'mgr',
          cgroup: '/user.slice/user@4001.service/app.slice/mgr.service',
          exe: '/lib/mgr',
        },
      ]),
    );
    should([...ferretsWithLivePane(table)]).eql([]);
  });
});

describe('whose: which ferrets count as ended', () => {
  const NOW = Date.parse('2026-12-25T04:00:00.000Z');
  const LONG_AGO = '2026-12-25T03:00:00.000Z';
  const stopped = (extra: Record<string, unknown> = {}) => ({ state: 'stopped' as const, stateAt: LONG_AGO, ...extra });

  it('a stopped one (ten minutes or more), an ARCHIVED one (still read by id, stopped) and one whose files are purged are all ended; a live one is running', () => {
    should(ferretStateOf(stopped(), undefined, NOW)).equal('ended');
    should(ferretStateOf(undefined, true, NOW)).equal('ended');
    for (const state of ['starting', 'working', 'idle'] as const)
      should(ferretStateOf({ state }, undefined, NOW)).equal('running');
  });

  it('ended for a MOMENT is not left over: stopped less than ten minutes ago (a restart, a move, a crash the Warden brings back) is unclear', () => {
    const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
    should(ferretStateOf(stopped({ stateAt: at(0) }), undefined, NOW)).be.undefined();
    should(ferretStateOf(stopped({ stateAt: at(9.99) }), undefined, NOW)).be.undefined();
    should(ferretStateOf(stopped({ stateAt: at(10) }), undefined, NOW)).equal('ended');
    should(ferretStateOf(stopped({ stateAt: at(11) }), undefined, NOW)).equal('ended');
  });

  it('a moment that cannot be read, or lies in the future, is not old enough', () => {
    should(ferretStateOf({ state: 'stopped' }, undefined, NOW)).be.undefined();
    should(ferretStateOf(stopped({ stateAt: 'not a time' }), undefined, NOW)).be.undefined();
    should(ferretStateOf(stopped({ stateAt: new Date(NOW + 60_000).toISOString() }), undefined, NOW)).be.undefined();
  });

  it('a limit left on the record does not keep a ferret unclear when the end was a choice (a stop, a finish)', () => {
    for (const kind of ['stopped', 'completed', 'clean_exit'])
      should(ferretStateOf(stopped({ cause: { kind }, quota: { atLimit: true } }), undefined, NOW)).equal('ended');
    should(
      ferretStateOf(stopped({ cause: { kind: 'agent_crashed' }, quota: { atLimit: true } }), undefined, NOW),
    ).be.undefined();
  });

  it('a ferret whose login ended waits to come back by itself: unclear (unknown), not ended', () => {
    should(ferretStateOf(stopped({ cause: { kind: 'login_ended' } }), undefined, NOW)).be.undefined();
  });

  it('every other end cause is ended after ten minutes: a crash, a stop, a clean exit, a failed start', () => {
    for (const kind of [
      'tmux_crashed',
      'terminal_gone',
      'signal',
      'agent_crashed',
      'stopped',
      'completed',
      'start_failed',
      'clean_exit',
    ])
      should(ferretStateOf(stopped({ cause: { kind } }), undefined, NOW)).equal('ended');
  });

  it('a stopped ferret that declared a wait is unclear: it comes back by itself', () => {
    should(ferretStateOf(stopped({ waiting: { until: 'later' } }), undefined, NOW)).be.undefined();
  });

  it('a stopped ferret at its quota limit is unclear: it comes back when the quota resets', () => {
    should(ferretStateOf(stopped({ quota: { atLimit: true } }), undefined, NOW)).be.undefined();
    should(ferretStateOf(stopped({ quota: { atLimit: false } }), undefined, NOW)).equal('ended');
  });

  it('an id nothing has heard of stays unknown, so its processes are unclear', () => {
    should(ferretStateOf(undefined, undefined, NOW)).be.undefined();
    should(ferretStateOf(undefined, false, NOW)).be.undefined();
  });
});

describe("whose: a ferret that is alive but is not this registry's running one is never ended by guesswork", () => {
  // The registry knows nothing of these ids (another daemon's ferrets, one stopped two minutes ago, one that waits): state undefined.
  // 'gone-ferret' is "ended" in the registry while its pane lives.
  const own = (id: string) => `${slice(id)}/${agentScopeName(id, launchNonce())}`;
  const terminal = (id: string) => `${slice(id)}/${agentScopeName(id, `t${launchNonce()}`)}`;
  const TMUX: FakeProc = {
    pid: 50,
    ppid: 1,
    comm: 'tmux: server',
    cgroup: '/user.slice/keeper.scope',
    exe: '/usr/bin/tmux',
  };
  const shapes = (id: string): readonly FakeProc[] => [
    TMUX,
    // the pane directly under tmux, a launcher's child under a shell script (Codex shape), and a program of its terminal
    { pid: 60, ppid: 50, comm: 'claude', cgroup: own(id), exe: '/usr/bin/claude' },
    { pid: 61, ppid: 50, comm: 'sh', cgroup: own(id), exe: '/bin/sh' },
    { pid: 62, ppid: 61, comm: 'codex', cgroup: own(id), exe: '/usr/bin/codex' },
    { pid: 63, ppid: 50, comm: 'vite', cgroup: terminal(id), exe: '/usr/bin/node' },
  ];
  const read = async (id: string, pid: number) => {
    const table = await readProcTable(fakeSource(shapes(id)));
    return await whoseOf(table.get(pid) as ProcFacts, 'a1', context, table);
  };

  for (const [what, id] of [
    ["an id nobody knows (another daemon's ferret, or one stopped two minutes ago)", 'other-daemons-ferret'],
    ['one the registry calls ended while its pane lives', 'gone-ferret'],
  ] as const) {
    it(`${what}: its pane and a launcher's child are refused, never an unclear row`, async () => {
      for (const pid of [60, 61, 62]) should(await read(id, pid)).eql({ kind: 'unplaced', ferret: id });
    });

    it(`${what}: a program of its terminal stays unclear with its id`, async () => {
      should(await read(id, 63)).eql({ kind: 'process', whose: 'unclear', means: 'unclear', ferret: id });
    });
  }

  it('the same shapes of a ferret this registry calls running: the pane is named, the launcher child is refused', async () => {
    should(await read('b2', 60)).eql({ kind: 'process', whose: 'ferret', means: 'ends-ferret', ferret: 'b2' });
    should(await read('b2', 62)).eql({ kind: 'unplaced', ferret: 'b2' });
    should(await read('b2', 63)).eql({ kind: 'process', whose: 'ferret', means: 'ferret-terminal', ferret: 'b2' });
  });
});

describe("whose: a pane tmux pulled out of the ferret's slice is refused when the server is Ferretry's own", () => {
  const APP = '/user.slice/user-4001.slice/user@4001.service/app.slice';
  const OURS = `${APP}/${tmuxServerScopeName('ab12')}`;
  const SPAWN = `${APP}/tmux-spawn-5d1c.scope`;
  const DAEMON = `${APP}/ferretry.service`;
  const server = (cgroup: string | undefined): FakeProc => ({
    pid: 50,
    ppid: 1,
    comm: 'tmux: server',
    cgroup,
    exe: '/usr/bin/tmux',
  });
  const read = async (procs: readonly FakeProc[], pid: number, daemonGroup?: string) => {
    const table = await readProcTable(fakeSource(procs));
    return await whoseOf(
      table.get(pid) as ProcFacts,
      'a1',
      { ...context, daemonGroup: async () => daemonGroup },
      table,
    );
  };
  const strays: readonly FakeProc[] = [
    // the harness of a ferret tmux pulled out of its slice, a launcher's child under it, a program under that
    { pid: 61, ppid: 50, comm: 'claude', cgroup: SPAWN, exe: '/usr/bin/claude' },
    { pid: 62, ppid: 61, comm: 'node', cgroup: SPAWN, exe: '/usr/bin/node' },
    { pid: 63, ppid: 62, comm: 'vite', cgroup: SPAWN, exe: '/usr/bin/node' },
  ];

  it("the harness of such a ferret, its child and its grandchild are refused, never a card row (the server is in the daemon's tmux scope)", async () => {
    for (const pid of [61, 62, 63]) should(await read([server(OURS), ...strays], pid)).eql({ kind: 'unplaced' });
  });

  it('with limits off EVERY ferret stands there: no ferret slice anywhere, the same answer', async () => {
    should(await read([server(OURS), ...strays], 61)).eql({ kind: 'unplaced' });
  });

  it("a server still in the daemon's own group (not yet moved) is Ferretry's own too", async () => {
    should(await read([server(DAEMON), ...strays], 62, DAEMON)).eql({ kind: 'unplaced' });
  });

  it("a server whose place cannot be read is refused, never read as somebody else's", async () => {
    should(await read([server(undefined), ...strays], 62)).eql({ kind: 'unplaced' });
  });

  it("a person's own tmux (another server, another group) stays as today: their pane is still a card row", async () => {
    const mine = server('/user.slice/user-4001.slice/session-2.scope');
    should(await read([mine, ...strays], 61, DAEMON)).eql({ kind: 'process', whose: 'unclear', means: 'unclear' });
    const loose: FakeProc = {
      pid: 64,
      ppid: 50,
      comm: 'vim',
      cgroup: '/user.slice/user-4001.slice/session-2.scope',
      exe: '/usr/bin/vim',
    };
    should(await read([mine, loose], 64, DAEMON)).eql({ kind: 'process', whose: 'person', means: 'own' });
  });

  it("a terminal or job scope under the daemon's tmux keeps its own rule (it is not refused here)", async () => {
    const terminal = `${APP}/${agentScopeName('b2', `t${launchNonce()}`)}`;
    const proc: FakeProc = { pid: 65, ppid: 50, comm: 'vite', cgroup: terminal, exe: '/usr/bin/node' };
    should(await read([server(OURS), proc], 65)).not.eql({ kind: 'unplaced' });
  });

  it('a process in a ferret slice keeps the slice rules, whoever its tmux is', async () => {
    const inSlice: FakeProc = { pid: 66, ppid: 50, comm: 'sleep', cgroup: slice('gone-ferret'), exe: '/usr/bin/sleep' };
    should(await read([server(OURS), inSlice], 66)).eql({
      kind: 'process',
      whose: 'left-over',
      means: 'left-over',
      ferret: 'gone-ferret',
    });
  });

  it('a leftover of an ENDED ferret that systemd took over (parent 1 or the user manager) is still left-over: the rule takes nothing away', async () => {
    const manager: FakeProc = { pid: 90, ppid: 1, comm: 'mgr', cgroup: `${APP}/init.scope`, exe: '/lib/manager' };
    const orphans: readonly FakeProc[] = [
      server(OURS),
      manager,
      { pid: 71, ppid: 1, comm: 'sleep', cgroup: slice('gone-ferret'), exe: '/usr/bin/sleep' },
      { pid: 72, ppid: 90, comm: 'sleep', cgroup: slice('gone-ferret'), exe: '/usr/bin/sleep' },
    ];
    for (const pid of [71, 72])
      should(await read(orphans, pid)).eql({
        kind: 'process',
        whose: 'left-over',
        means: 'left-over',
        ferret: 'gone-ferret',
      });
  });

  it('a daemon group that cannot be read throws, so the row is left unproved', async () => {
    const table = await readProcTable(fakeSource([server(DAEMON), ...strays]));
    let caught = false;
    await whoseOf(
      table.get(62) as ProcFacts,
      'a1',
      {
        ...context,
        daemonGroup: async () => {
          throw new Error('unreadable');
        },
      },
      table,
    ).catch(() => (caught = true));
    should(caught).be.true();
  });
});

describe("whose: a browser's main process whose children all stand in one ferret's slice is that ferret's", () => {
  const APP = '/user.slice/user-4001.slice/user@4001.service/app.slice/app-chrome-4242.scope';
  const proc = (pid: number, ppid: number, cgroup: string | undefined, comm = 'chrome'): FakeProc => ({
    pid,
    ppid,
    comm,
    cgroup,
    exe: '/opt/chrome/chrome',
  });
  const read = async (procs: readonly FakeProc[], pid: number, caller = 'a1') => {
    const table = await readProcTable(fakeSource(procs));
    const found = table.get(pid);
    if (found === undefined) throw new Error('no such process');
    return await whoseOf(found, caller, context, table);
  };

  it("a test browser of an ENDED ferret (main in its own app scope, children in the ferret's slice) is left over", async () => {
    const procs = [proc(900, 90, APP), proc(901, 900, slice('gone-ferret')), proc(902, 900, slice('gone-ferret'))];
    should(await read(procs, 900)).eql({
      kind: 'process',
      whose: 'left-over',
      means: 'left-over',
      ferret: 'gone-ferret',
    });
  });

  it("a main process with no child at all stays the person's", async () => {
    should(await read([proc(900, 90, APP)], 900)).eql({ kind: 'process', whose: 'person', means: 'own' });
  });

  it("a main process with a child anywhere else, or children of two ferrets, stays the person's", async () => {
    const elsewhere = [
      proc(900, 90, APP),
      proc(901, 900, slice('gone-ferret')),
      proc(902, 900, '/user.slice/session-2.scope'),
    ];
    should(await read(elsewhere, 900)).eql({ kind: 'process', whose: 'person', means: 'own' });
    const two = [proc(900, 90, APP), proc(901, 900, slice('gone-ferret')), proc(902, 900, slice('gone-two'))];
    should(await read(two, 900)).eql({ kind: 'process', whose: 'person', means: 'own' });
  });

  it('a process outside an app scope with children in a ferret slice is not taken (only a browser main in its own app scope)', async () => {
    const procs = [proc(900, 90, '/user.slice/session-2.scope'), proc(901, 900, slice('gone-ferret'))];
    should(await read(procs, 900)).eql({ kind: 'process', whose: 'person', means: 'own' });
  });

  it("an ordinary program in an app scope (a person's terminal or editor) with a child in an ended ferret's slice stays the person's", async () => {
    for (const exe of ['/usr/bin/kitty', '/usr/bin/code', '/usr/bin/vim']) {
      const procs: FakeProc[] = [{ ...proc(900, 90, APP, 'terminal'), exe }, proc(901, 900, slice('gone-ferret'))];
      should(await read(procs, 900)).eql({ kind: 'process', whose: 'person', means: 'own' });
    }
  });

  it('each browser by its program file is taken; a name that only looks like one is not', async () => {
    for (const [exe, taken] of [
      ['/opt/google/chrome/google-chrome', true],
      ['/usr/lib/chromium/chromium', true],
      ['/usr/bin/msedge', true],
      ['/opt/brave/brave', true],
      ['/home/x/bin/chrome-helper', false],
    ] as const) {
      const procs: FakeProc[] = [{ ...proc(900, 90, APP), exe }, proc(901, 900, slice('gone-ferret'))];
      const answer = await read(procs, 900);
      should(answer.kind === 'process' && answer.whose === 'left-over').equal(taken);
    }
  });

  it("the caller's own ferret: the main of its own test browser is in its own group, not outside it", async () => {
    const procs = [proc(900, 90, APP), proc(901, 900, slice('a1'))];
    should(await read(procs, 900, 'a1')).eql({ kind: 'own-group' });
  });
});
