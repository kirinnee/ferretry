import { describe, it } from 'bun:test';
import should from 'should';
import {
  followPane,
  PanePlacementGuard,
  type PaneStart,
  SECOND_LOOK_MS,
  THIRD_LOOK_MS,
  outsideSentence,
  StrayPanes,
  runningStrays,
  strayPaneFinding,
  strayPaneSentence,
  sliceInCommand,
  agentScopeInCommand,
  agentScopeName,
  attachToScopeCommand,
} from '../../../../daemon/lib/cgroups/index.ts';

/**
 * A pane tmux took out of its ferret's group (tmux built with systemd support gives each pane a scope of its own, and the
 * later of the two movers wins; about 1 pane in 25 on a busy computer ended up outside its ferret's limits).
 */

const APP = '/user.slice/user-1000.slice/user@1000.service/app.slice';
const SLICE = 'ferretry-ferret-abc.slice';
const SCOPE = agentScopeName('abc', 'n0');
const OURS = `${APP}/${SLICE}/${SCOPE}`;
const TMUX = `${APP}/tmux-spawn-1111.scope`;
const BUS = 'unix:path=/run/user/1000/bus';
const PANE = 5000;

interface Proc {
  ppid: number;
  start: string;
  /** The program name; the harness unless a test says the launch wrapper is still asking. */
  comm?: string;
}

interface Mode {
  /** The user manager says no. */
  refuse?: string;
  /** The user manager says yes and does nothing. */
  ignore?: boolean;
  /** No bus address. */
  noBus?: boolean;
  /** Runs when the manager is asked, before it answers. */
  onCall?: (argv: readonly string[]) => void;
  /** Runs at the second look's wait: what tmux did meanwhile. */
  atSecondLook?: () => void;
  /** Runs at the third look's wait. */
  atThirdLook?: () => void;
  /** Runs at every wait of the wrapper's 250 ms, with how many there were. */
  atWrapperWait?: (count: number) => void;
  /** The call itself cannot be made (the program is missing): the port throws with these words. */
  throwCall?: string;
  /** The manager refuses every attach call, with these words. */
  refuseAttach?: string;
  /** The manager accepts every attach call and does nothing. */
  ignoreAttach?: boolean;
  /** This child ends as the first attach call that names it goes out, and the manager refuses that whole call. */
  dieAtAttach?: number;
  /** The manager answers, and does the move only at its n-th 50 ms wait. */
  lateManager?: number;
}

function world(mode: Mode = {}) {
  const cgroupOf = new Map<number, string>([[PANE, OURS]]);
  const procs = new Map<number, Proc>([[PANE, { ppid: 4000, start: '900' }]]);
  const ran: (readonly string[])[] = [];
  const waited: number[] = [];
  let wrapperWaits = 0;
  let settleWaits = 0;
  let pending: (() => void) | undefined;
  const settle = (argv: readonly string[]): void => {
    const move = argv[6] === 'StartTransientUnit';
    const scope = argv[8] ?? '';
    const at = move ? 13 : 10;
    const count = Number(argv[at]);
    for (const text of argv.slice(at + 1, at + 1 + count)) cgroupOf.set(Number(text), `${APP}/${SLICE}/${scope}`);
  };
  const guard = new PanePlacementGuard({
    placement: {
      placement: async pid => {
        const path = cgroupOf.get(pid);
        if (path === undefined) throw new Error(`no such process ${String(pid)}`);
        return `0::${path}\n`;
      },
    },
    processes: {
      members: async cgroup => [...cgroupOf.entries()].filter(([, path]) => path === cgroup).map(([pid]) => pid),
      identity: async pid => {
        const proc = procs.get(pid);
        return cgroupOf.has(pid) && proc !== undefined
          ? { ppid: proc.ppid, start: proc.start, comm: proc.comm ?? 'claude' }
          : undefined;
      },
    },
    commands: {
      execute: async argv => {
        ran.push(argv);
        mode.onCall?.(argv);
        if (mode.throwCall !== undefined) throw new Error(mode.throwCall);
        const attach = argv.includes('AttachProcessesToUnit');
        if (attach && mode.refuseAttach !== undefined) return { code: 1, stdout: '', stderr: mode.refuseAttach };
        if (attach && mode.ignoreAttach === true) return { code: 0, stdout: '', stderr: '' };
        if (
          attach &&
          mode.dieAtAttach !== undefined &&
          cgroupOf.has(mode.dieAtAttach) &&
          argv.includes(String(mode.dieAtAttach))
        ) {
          cgroupOf.delete(mode.dieAtAttach);
          return { code: 1, stdout: '', stderr: `No such process ${String(mode.dieAtAttach)}` };
        }
        if (mode.refuse !== undefined) return { code: 1, stdout: '', stderr: mode.refuse };
        if (mode.lateManager !== undefined) pending = () => settle(argv);
        else if (mode.ignore !== true) settle(argv);
        return { code: 0, stdout: '', stderr: '' };
      },
    },
    busAddress: () => (mode.noBus === true ? undefined : BUS),
    nonce: () => 'fresh1',
    pause: async ms => {
      waited.push(ms);
      if (ms === SECOND_LOOK_MS) mode.atSecondLook?.();
      if (ms === THIRD_LOOK_MS) mode.atThirdLook?.();
      if (ms === 250) {
        wrapperWaits += 1;
        mode.atWrapperWait?.(wrapperWaits);
      }
      if (ms === 50) {
        settleWaits += 1;
        if (settleWaits === mode.lateManager) pending?.();
      }
    },
  });
  const start: PaneStart = {
    ferret: 'abc',
    pid: PANE,
    scope: SCOPE,
    slice: SLICE,
    scopeFor: nonce => agentScopeName('abc', nonce),
  };
  return { cgroupOf, procs, ran, waited, guard, start };
}

describe('a pane in its ferret scope', () => {
  it('is looked at again after a second and a half and after ten more, and left alone', async () => {
    // Arrange
    const w = world();

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'ours' });
    should(w.ran).deepEqual([]);
    should(w.waited).deepEqual([SECOND_LOOK_MS, THIRD_LOOK_MS]);
  });
});

describe('a pane tmux moved out of its scope', () => {
  it('is put back into a new scope of the same slice, with the processes under it, and the new scope is said', async () => {
    // Arrange: tmux's own scope arrives AFTER the first look; a child and a grandchild already run under the pane
    const w = world({
      atSecondLook: () => {
        for (const pid of [PANE, 5001, 5002]) w.cgroupOf.set(pid, TMUX);
      },
    });
    w.cgroupOf.set(5001, OURS);
    w.cgroupOf.set(5002, OURS);
    w.procs.set(5001, { ppid: PANE, start: '901' });
    w.procs.set(5002, { ppid: 5001, start: '902' });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'moved', scope: agentScopeName('abc', 'fresh1') });
    should(w.ran).have.length(2);
    should(w.ran[0]).containDeep(['StartTransientUnit', 'PIDs', 'au', '1', '5000', 'Slice', 's', SLICE]);
    should(w.ran[0]).not.containEql('5001');
    // Five properties: without the last one the manager refuses every child (measured 2026-12-28).
    should(w.ran[0]?.[10]).equal('5');
    should(w.ran[0]?.slice(-4)).deepEqual(['Delegate', 'b', 'true', '0']);
    should(w.ran[1]).deepEqual(
      attachToScopeCommand({ scope: agentScopeName('abc', 'fresh1'), pids: [5001, 5002], busAddress: BUS }),
    );
    should(w.ran[0]?.[8]).equal(agentScopeName('abc', 'fresh1'));
    should(w.cgroupOf.get(PANE)).equal(`${APP}/${SLICE}/${agentScopeName('abc', 'fresh1')}`);
  });

  it('is put back with what runs under it when tmux takes it out only after the second look', async () => {
    // Arrange: a full computer, where the manager does what tmux asked seconds after the harness began
    const w = world({
      atThirdLook: () => {
        for (const pid of [PANE, 5001]) w.cgroupOf.set(pid, TMUX);
      },
    });
    w.cgroupOf.set(5001, OURS);
    w.procs.set(5001, { ppid: PANE, start: '901' });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    const scope = agentScopeName('abc', 'fresh1');
    should(outcome).deepEqual({ kind: 'moved', scope });
    should([PANE, 5001].map(pid => w.cgroupOf.get(pid))).deepEqual(Array(2).fill(`${APP}/${SLICE}/${scope}`));
  });

  it('is not said when the pane ended before the third look', async () => {
    const w = world({ atThirdLook: () => void w.cgroupOf.delete(PANE) });
    should(await w.guard.check(w.start)).deepEqual({ kind: 'ended' });
    should(w.ran).deepEqual([]);
  });

  it('moves only what descends from the pane: another process of the same old group stays where it is', async () => {
    // Arrange
    const w = world({ atSecondLook: () => w.cgroupOf.set(PANE, TMUX) });
    w.cgroupOf.set(7000, TMUX);
    w.procs.set(7000, { ppid: 1, start: '5' });

    // Act
    await w.guard.check(w.start);

    // Assert
    should(w.cgroupOf.get(7000)).equal(TMUX);
    should(w.ran[0]).not.containEql('7000');
  });

  it('is said stray when the manager accepted the move and the pane is still not in its scope', async () => {
    // Arrange
    const w = world({ ignore: true, atSecondLook: () => w.cgroupOf.set(PANE, TMUX) });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome.kind).equal('stray');
    should(w.ran).have.length(1);
  });

  it('is said stray, with the manager words, when the manager refuses', async () => {
    // Arrange
    const w = world({ refuse: 'Access denied', atSecondLook: () => w.cgroupOf.set(PANE, TMUX) });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'stray', reason: 'Access denied' });
  });

  it('is said stray, never moved, where the daemon has no user manager bus', async () => {
    // Arrange
    const w = world({ noBus: true, atSecondLook: () => w.cgroupOf.set(PANE, TMUX) });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome.kind).equal('stray');
    should(w.ran).deepEqual([]);
  });

  it('is not said when the pane ended meanwhile', async () => {
    // Arrange: the pane program ended between the first look and the second
    const w = world({ atSecondLook: () => w.cgroupOf.delete(PANE) });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'ended' });
    should(w.ran).deepEqual([]);
  });

  it('is not said when the pane ended between the look and the move', async () => {
    // Arrange: the call goes out and the pane is gone when the manager is asked to move it
    const w = world({
      refuse: 'No such process',
      atSecondLook: () => w.cgroupOf.set(PANE, TMUX),
      onCall: () => w.cgroupOf.delete(PANE),
    });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'ended' });
  });

  it('never moves a number that was reused: a process with another start time is dropped', async () => {
    // Arrange: 5001 stood under the pane when listed and is another process by the time the call goes out
    const w = world({ atSecondLook: () => w.cgroupOf.set(PANE, TMUX) });
    w.cgroupOf.set(5001, TMUX);
    w.procs.set(5001, { ppid: PANE, start: '901' });
    let reads = 0;
    const real = w.procs.get.bind(w.procs);
    w.procs.get = pid => {
      if (pid !== 5001) return real(pid);
      reads += 1;
      if (reads > 1) return { ppid: 1, start: '99999' };
      return real(pid);
    };

    // Act
    await w.guard.check(w.start);

    // Assert
    should(w.ran).have.length(1);
  });

  it('attaches a child that started while the pane was being moved, to the same scope', async () => {
    // Arrange: a child appears in the old group as the move happens
    const w = world({
      atSecondLook: () => w.cgroupOf.set(PANE, TMUX),
      onCall: argv => {
        if (!argv.includes('StartTransientUnit')) return;
        w.cgroupOf.set(6001, TMUX);
        w.procs.set(6001, { ppid: PANE, start: '950' });
      },
    });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome.kind).equal('moved');
    should(w.ran).have.length(2);
    should(w.ran[1]).deepEqual(
      attachToScopeCommand({ scope: agentScopeName('abc', 'fresh1'), pids: [6001], busAddress: BUS }),
    );
  });

  it('is not known, never ok, when the place cannot be read', async () => {
    // Arrange: a process that is there and whose cgroup cannot be read
    const w = world();
    const broken = new PanePlacementGuard({
      placement: { placement: async () => Promise.reject(new Error('permission denied')) },
      processes: { members: async () => [], identity: async () => ({ ppid: 1, start: '1', comm: 'claude' }) },
      commands: { execute: async () => ({ code: 0, stdout: '', stderr: '' }) },
      busAddress: () => BUS,
      nonce: () => 'fresh1',
      pause: async () => undefined,
    });

    // Act
    const outcome = await broken.check(w.start);

    // Assert
    should(outcome.kind).equal('not-known');
  });
});

describe('what a wrapped launch tells the look', () => {
  it('the unit and the slice come from the same argv, and an unwrapped command has none', () => {
    // Arrange
    const wrapped = ['systemd-run', '--user', '--scope', `--unit=${SCOPE}`, `--slice=${SLICE}`, '--', 'claude'];

    // Act and Assert
    should(agentScopeInCommand(wrapped)).equal(SCOPE);
    should(sliceInCommand(wrapped)).equal(SLICE);
    should(sliceInCommand(['claude'])).equal(undefined);
  });

  it('the attach call names the scope, an empty sub-group and every pid', () => {
    should(attachToScopeCommand({ scope: 'x.scope', pids: [7, 8], busAddress: BUS })).containDeep([
      'AttachProcessesToUnit',
      'ssau',
      'x.scope',
      '',
      '2',
      '7',
      '8',
    ]);
  });
});

describe('the stray panes', () => {
  it('are kept until the next start of the same ferret is in its scope, and the doctor names the ferret', () => {
    // Arrange
    const strays = new StrayPanes();
    strays.note('abc', 'Access denied');

    // Act and Assert
    const finding = strayPaneFinding(strays.list(), () => 'maleigha');
    should(finding?.state).equal('warn');
    should(finding?.detail).containEql('maleigha');
    should(strayPaneSentence('maleigha', 'Access denied')).containEql('maleigha');
    strays.clear('abc');
    should(strayPaneFinding(strays.list(), () => 'maleigha')).equal(undefined);
  });
});

describe('programs that stayed outside although their pane went back', () => {
  const starts = new Map([
    [5001, '901'],
    [5002, '902'],
    [7001, '700'],
  ]);
  const startOf = async (pid: number) => starts.get(pid);

  it('are named by number and start in the answer of the look', async () => {
    // Arrange
    const w = world({ refuseAttach: 'Access denied', atSecondLook: () => w.cgroupOf.set(PANE, TMUX) });
    w.cgroupOf.set(5001, TMUX);
    w.procs.set(5001, { ppid: PANE, start: '901' });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should((outcome as { left?: { programs: unknown } }).left?.programs).deepEqual([{ pid: 5001, start: '901' }]);
  });

  it('are counted while they run, also after a restart of the ferret, and never when the number is another program', async () => {
    // Arrange
    const strays = new StrayPanes();
    strays.noteOutside('abc', [{ pid: 5001, start: '901' }]);
    strays.noteOutside('abc', [
      { pid: 5002, start: '902' },
      { pid: 7001, start: 'an older one' },
    ]);
    strays.clear('abc');

    // Act and Assert
    should(await strays.outside(startOf)).deepEqual([{ ferret: 'abc', programs: 2 }]);
    starts.delete(5001);
    should(await strays.outside(startOf)).deepEqual([{ ferret: 'abc', programs: 1 }]);
    starts.delete(5002);
    should(await strays.outside(startOf)).deepEqual([]);
  });

  it('are said to a ferret only of the ferrets it may read', async () => {
    // Arrange
    const strays = new StrayPanes();
    strays.noteOutside('mine', [{ pid: 7001, start: '700' }]);
    strays.noteOutside('other', [{ pid: 7001, start: '700' }]);

    // Act and Assert
    should(await strays.outside(startOf, ferret => ferret === 'mine')).deepEqual([{ ferret: 'mine', programs: 1 }]);
    should(await strays.outside(startOf)).have.length(2);
  });

  it('are said in plain words', () => {
    should(outsideSentence('maleigha', 1)).equal(
      '1 program of maleigha runs outside its memory limit. Restart that ferret; if it runs on by itself, it stays named here.',
    );
    should(outsideSentence('maleigha', 2)).equal(
      '2 programs of maleigha run outside their memory limit. Restart that ferret; those that run on by themselves stay named here.',
    );
  });
});

describe('a slow launch wrapper is not a stray', () => {
  it('waits while the pane still runs systemd-run, then finds it in its own scope: no move, no word', async () => {
    // Arrange: the pane stands in tmux's scope for three looks, still the wrapper; then the wrapper's own call lands
    const w = world({
      atWrapperWait: count => {
        if (count === 3) {
          w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'claude' });
          w.cgroupOf.set(PANE, OURS);
        }
      },
    });
    w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'systemd-run' });
    w.cgroupOf.set(PANE, TMUX);

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'ours' });
    should(w.ran).deepEqual([]);
    should(w.waited.slice(0, 4)).deepEqual([250, 250, 250, SECOND_LOOK_MS]);
  });

  it('waits for env as well, and a pane that ends while the wrapper asks says nothing', async () => {
    // Arrange
    const w = world({
      atWrapperWait: count => {
        if (count === 2) w.cgroupOf.delete(PANE);
      },
    });
    w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'env' });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'ended' });
    should(w.ran).deepEqual([]);
  });

  it('is "not known" after 60 s of the wrapper, with no move', async () => {
    // Arrange
    const w = world();
    w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'systemd-run' });
    w.cgroupOf.set(PANE, TMUX);

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome.kind).equal('not-known');
    should(w.ran).deepEqual([]);
    should(w.waited.filter(ms => ms === 250).length).equal(240);
  });

  it("never moves a pane out of a group that is not tmux's", async () => {
    // Arrange: the wrapper is slow, then the harness runs in some other foreign group
    const other = `${APP}/app-gnome-terminal-1234.scope`;
    const w = world({
      atWrapperWait: count => {
        if (count === 2) w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'claude' });
      },
    });
    w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'env' });
    w.cgroupOf.set(PANE, other);

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome.kind).equal('not-known');
    should(w.ran).deepEqual([]);
  });

  it('waits while the pane still carries the name of tmux itself, then env, then systemd-run: no move, no word', async () => {
    // Arrange: tmux: server, then env, then systemd-run, and only then the harness in its own scope
    const w = world({
      atWrapperWait: count => {
        if (count === 1) w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'env' });
        if (count === 2) w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'systemd-run' });
        if (count === 3) {
          w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'claude' });
          w.cgroupOf.set(PANE, OURS);
        }
      },
    });
    w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'tmux: server' });
    w.cgroupOf.set(PANE, TMUX);

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'ours' });
    should(w.ran).deepEqual([]);
  });

  it('reads the program again at the second look: systemd-run again past the 1.5 s is waited for, never moved', async () => {
    // Arrange: the first read says the harness; 1.5 s later the pane is systemd-run again in tmux's scope
    const w = world({
      atSecondLook: () => {
        w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'systemd-run' });
        w.cgroupOf.set(PANE, TMUX);
      },
      atWrapperWait: count => {
        if (count === 2) {
          w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'claude' });
          w.cgroupOf.set(PANE, OURS);
        }
      },
    });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'ours' });
    should(w.ran).deepEqual([]);
  });

  it('still moves the ordinary stray after the wrapper became the harness', async () => {
    // Arrange
    const w = world({
      atWrapperWait: count => {
        if (count === 2) w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'claude' });
      },
      atSecondLook: () => w.cgroupOf.set(PANE, TMUX),
    });
    w.procs.set(PANE, { ppid: 4000, start: '900', comm: 'systemd-run' });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'moved', scope: agentScopeName('abc', 'fresh1') });
  });
});

describe('a manager that answers late', () => {
  it('is waited for up to ten seconds, and the new scope is still recorded', async () => {
    // Arrange: the move shows in the cgroup file only at the 100th wait of 50 ms (five seconds)
    const w = world({ atSecondLook: () => w.cgroupOf.set(PANE, TMUX), lateManager: 100 });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'moved', scope: agentScopeName('abc', 'fresh1') });
  });
});

describe('a pane that is ours is always said moved', () => {
  const strayed = (mode: Mode) => {
    const w = world({ ...mode, atSecondLook: () => w.cgroupOf.set(PANE, TMUX) });
    w.cgroupOf.set(5001, TMUX);
    w.procs.set(5001, { ppid: PANE, start: '901' });
    return w;
  };

  it('when the attach of a child is refused: moved with its scope, the child stays behind in one line', async () => {
    // Arrange
    const w = strayed({ refuseAttach: 'Access denied' });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome.kind).equal('moved');
    should(outcome).have.property('scope', agentScopeName('abc', 'fresh1'));
    should((outcome as { left?: { line: string } }).left?.line).containEql('Access denied');
    should(w.ran).have.length(3);
  });

  it('when the attach is accepted and the child is still outside: moved, one line', async () => {
    // Arrange
    const w = strayed({ ignoreAttach: true });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome.kind).equal('moved');
    should((outcome as { left?: { line: string } }).left?.line).containEql('still outside');
  });

  it('when one child ended and the manager refused the whole call: the other is attached child by child, nothing is left', async () => {
    // Arrange
    const w = strayed({ dieAtAttach: 5001 });
    w.cgroupOf.set(5002, TMUX);
    w.procs.set(5002, { ppid: PANE, start: '902' });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'moved', scope: agentScopeName('abc', 'fresh1') });
    should(w.cgroupOf.get(5002)).equal(`${APP}/${SLICE}/${agentScopeName('abc', 'fresh1')}`);
    should(w.ran[0]).not.containEql('5001');
    should(w.ran[0]).not.containEql('5002');
  });

  it('the pane is moved alone: a child that ended never makes the pane own call fail', async () => {
    // Arrange
    const w = strayed({ dieAtAttach: 5001 });

    // Act
    await w.guard.check(w.start);

    // Assert
    should(w.ran[0]).containDeep(['StartTransientUnit', '1', '5000']);
    should(w.ran[0]).not.containEql('5001');
  });
});

describe('a number that is not the pane any more', () => {
  it('is never moved: the start time read at the first look is the pane, a later one is another process', async () => {
    // Arrange: the pane ended and its number now belongs to a shell in someone's own tmux scope
    const w = world({
      atSecondLook: () => {
        w.procs.set(PANE, { ppid: 1, start: '999', comm: 'bash' });
        w.cgroupOf.set(PANE, TMUX);
      },
    });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'ended' });
    should(w.ran).deepEqual([]);
  });
});

describe('the doctor and the stopped ferrets', () => {
  it('leaves out a ferret that does not run, because only a start clears a stray', async () => {
    // Arrange
    const strays = [
      { ferret: 'a', reason: 'x' },
      { ferret: 'b', reason: 'y' },
    ];

    // Act
    const kept = await runningStrays(strays, async ferret => ferret === 'a');

    // Assert
    should(kept).deepEqual([{ ferret: 'a', reason: 'x' }]);
  });
});

describe('when something unexpected happens during the look', () => {
  it('says not known, never ok, when a read throws', async () => {
    // Arrange
    const w = world();
    const broken = new PanePlacementGuard({
      placement: { placement: async () => `0::${OURS}\n` },
      processes: {
        members: async () => [],
        identity: async () => {
          throw new Error('boom');
        },
      },
      commands: { execute: async () => ({ code: 0, stdout: '', stderr: '' }) },
      busAddress: () => BUS,
      nonce: () => 'fresh1',
      pause: async () => undefined,
    });

    // Act
    const outcome = await broken.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'not-known', reason: 'boom' });
  });

  it('treats a call that cannot be made as a refusal with its words', async () => {
    // Arrange
    const w = world({ throwCall: 'busctl: not found', atSecondLook: () => w.cgroupOf.set(PANE, TMUX) });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'stray', reason: 'busctl: not found' });
  });

  it('says nothing when the pane ends after the manager accepted the move', async () => {
    // Arrange
    const w = world({
      ignore: true,
      atSecondLook: () => w.cgroupOf.set(PANE, TMUX),
      onCall: () => w.cgroupOf.delete(PANE),
    });

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert
    should(outcome).deepEqual({ kind: 'ended' });
  });
});

describe('following a pane after its start', () => {
  const later = async (): Promise<void> => {
    await new Promise<void>(resolve => setTimeout(resolve, 5));
  };

  it('hands the new scope to the record', async () => {
    // Arrange
    const seen: string[] = [];

    // Act
    followPane(
      async () => 'new.scope',
      'abc',
      5000,
      ['x'],
      async scope => void seen.push(scope),
    );
    await later();

    // Assert
    should(seen).deepEqual(['new.scope']);
  });

  it('records nothing when the pane was not moved, has no pid, or the guard is not there', async () => {
    // Arrange
    const seen: string[] = [];
    let asked = 0;
    const record = async (scope: string): Promise<void> => void seen.push(scope);

    // Act
    followPane(async () => undefined, 'abc', 5000, ['x'], record);
    followPane(
      async () => {
        asked += 1;
        return 'x.scope';
      },
      'abc',
      undefined,
      ['x'],
      record,
    );
    followPane(undefined, 'abc', 5000, ['x'], record);
    await later();

    // Assert
    should(seen).deepEqual([]);
    should(asked).equal(0);
  });

  it('never throws, whatever the guard or the record does', async () => {
    // Arrange and Act
    followPane(
      async () => Promise.reject(new Error('guard')),
      'abc',
      5000,
      ['x'],
      async () => undefined,
    );
    followPane(
      async () => 'new.scope',
      'abc',
      5000,
      ['x'],
      async () => Promise.reject(new Error('record')),
    );
    await later();

    // Assert: nothing escaped
    should(true).equal(true);
  });
});

describe('children that do not follow', () => {
  it('a refused child is not waited for, and the others share one wait', async () => {
    // Arrange: two children stay outside although the manager accepted; the pane's own move is fine
    const w = world({ ignoreAttach: true, atSecondLook: () => w.cgroupOf.set(PANE, TMUX) });
    for (const [pid, start] of [
      [5001, '901'],
      [5002, '902'],
    ] as const) {
      w.cgroupOf.set(pid, TMUX);
      w.procs.set(pid, { ppid: PANE, start });
    }

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert: both are said in one line, and the 50 ms waits are one series (about 200), not one per child (about 400)
    should((outcome as { left?: { line: string } }).left?.line).containEql('2 process(es)');
    should(w.waited.filter(ms => ms === 50).length).be.below(260);
  });
});

describe('twelve children that the manager refuses', () => {
  it('are said in one line and not waited for at all', async () => {
    // Arrange
    const w = world({ refuseAttach: 'Access denied', atSecondLook: () => w.cgroupOf.set(PANE, TMUX) });
    for (let n = 1; n <= 12; n += 1) {
      w.cgroupOf.set(5000 + n, TMUX);
      w.procs.set(5000 + n, { ppid: PANE, start: String(900 + n) });
    }

    // Act
    const outcome = await w.guard.check(w.start);

    // Assert: the answer comes at once, with the scope, and no 50 ms wait was spent on a refused child
    should(outcome.kind).equal('moved');
    should((outcome as { left?: { line: string } }).left?.line).containEql('12 process(es)');
    should(w.waited.filter(ms => ms === 50).length).equal(0);
  });
});
