import { describe, it } from 'bun:test';
import should from 'should';
import { CgroupFleetMemory } from '../../../../daemon/adapters/cgroups/fleet-memory.ts';
import {
  BROWSER_SLICE,
  CgroupLaunchPlanner,
  EnforcementRuntime,
  type CgroupCommandResult,
  FerretLocks,
  FLEET_SLICE,
  ferretSliceName,
  LAUNCH_GRACE_MS,
  REAP_BATCH,
  type SliceLook,
  SliceReaper,
} from '../../../../daemon/lib/cgroups/index.ts';
import { unmeasuredHostFacts } from '../../../../daemon/adapters/cgroups/index.ts';

const MANAGER = '/user.slice/user-1000.slice/user@1000.service';
const FLEET = `/sys/fs/cgroup${MANAGER}/${FLEET_SLICE}`;
const ids = (count: number, prefix: string) => Array.from({ length: count }, (_, index) => `${prefix}-${index}`);

describe('the look at the fleet', () => {
  it('should open only the slices of ferrets running now, whatever the folder holds, and still find one killed whole', async () => {
    // Arrange — 5,000 leftover slices, 3 live ferrets, and one ended ferret the previous look had seen
    const reads: string[] = [];
    const files = new Map<string, string>([[`${FLEET}/memory.events`, 'high 0\noom_kill 0\n']]);
    for (const id of [...ids(5000, 'old'), ...ids(3, 'live'), 'gone']) {
      const slice = `${FLEET}/${ferretSliceName(id)}`;
      files.set(`${slice}/memory.events`, 'high 0\noom_kill 0\n');
      files.set(`${slice}/x.scope/memory.events`, 'high 0\noom_kill 0\n');
    }
    const memory = new CgroupFleetMemory(
      { ...unmeasuredHostFacts(), platform: 'linux', ownCgroup: `${MANAGER}/app.slice/fyd.service` },
      undefined,
      '/sys/fs/cgroup',
      '/proc',
      async () => ids(3, 'live'),
      {
        text: async path => {
          reads.push(path);
          return files.get(path);
        },
        list: async path => {
          reads.push(path);
          return path.endsWith('.slice') ? ['x.scope'] : [];
        },
      },
    );

    // Act
    const sighting = await memory.read([ferretSliceName('gone')]);

    // Assert
    should(sighting?.scopes.map(scope => scope.scope).sort()).deepEqual(
      [...ids(3, 'live'), 'gone'].map(id => ferretSliceName(id)).sort(),
    );
    should(reads.filter(path => path.includes('old-'))).deepEqual([]);
    should(reads.length).be.below(100);
  });
});

/** A fake host: which slices exist, what each holds, and what systemctl was told. */
function host(
  over: { readonly look?: Record<string, SliceLook>; readonly refuse?: boolean; readonly throws?: boolean } = {},
) {
  let now = 10_000_000;
  const told: string[] = [];
  const warned: string[] = [];
  const calls: (readonly string[])[] = [];
  const names: string[] = [];
  const ended = new Set<string>();
  const locks = new FerretLocks();
  const reaper = new SliceReaper({
    slices: { names: async () => names, look: async slice => over.look?.[slice] ?? 'empty' },
    commands: {
      execute: async (argv): Promise<CgroupCommandResult> => {
        calls.push(argv);
        told.push(argv.slice(3).join(' '));
        if (over.throws === true) throw new Error('systemctl is not installed');
        return over.refuse === true ? { code: 1, stdout: '', stderr: 'refused' } : { code: 0, stdout: '', stderr: '' };
      },
    },
    ended: async () => ended,
    stillEnded: async id => ended.has(id),
    locks,
    now: () => now,
    warn: message => warned.push(message),
  });
  return {
    reaper,
    told,
    warned,
    calls,
    locks,
    ended,
    names,
    add: (id: string, isEnded = true) => {
      names.push(ferretSliceName(id));
      if (isEnded) ended.add(id);
    },
    advance: (ms: number) => (now += ms),
    now: () => now,
  };
}

describe('removing the slice of an ended ferret', () => {
  it('should stop the empty slice and remove its drop-ins', async () => {
    // Arrange
    const h = host();
    h.add('one');

    // Act
    const tick = await h.reaper.tick();

    // Assert
    should(tick.removed).equal(1);
    should(h.told).deepEqual([`stop ${ferretSliceName('one')}`, `revert ${ferretSliceName('one')}`]);
  });

  it('should never make systemd reload the user manager: every call says --no-reload', async () => {
    // Arrange
    const h = host();
    h.add('one');
    h.add('two');

    // Act
    await h.reaper.tick();

    // Assert
    should(h.calls).have.length(4);
    for (const call of h.calls) should(call.slice(0, 3)).deepEqual(['systemctl', '--user', '--no-reload']);
  });

  it('should leave alone every slice that is not an ended ferret of this daemon', async () => {
    // Arrange — a running ferret, a ferret nobody here knows, the fleet's and the browser's own, a lookalike
    const h = host();
    h.add('running', false);
    h.names.push(ferretSliceName('stranger'), FLEET_SLICE, BROWSER_SLICE, 'ferretry_fleet-xyz.slice.bak');

    // Act
    const tick = await h.reaper.tick();

    // Assert
    should(tick.removed).equal(0);
    should(h.told).deepEqual([]);
  });

  it('should never stop a slice that holds anything, or whose state it cannot read', async () => {
    // Arrange
    const h = host({ look: { [ferretSliceName('busy')]: 'busy', [ferretSliceName('odd')]: 'unknown' } });
    h.add('busy');
    h.add('odd');

    // Act
    const tick = await h.reaper.tick();

    // Assert
    should([tick.removed, h.told]).deepEqual([0, []]);
  });

  it('should only revert the drop-ins of a slice that is already gone', async () => {
    // Arrange
    const h = host({ look: { [ferretSliceName('gone')]: 'gone' } });
    h.add('gone');

    // Act
    await h.reaper.tick();

    // Assert
    should(h.told).deepEqual([`revert ${ferretSliceName('gone')}`]);
  });

  it('should take a few per tick, never all at once', async () => {
    // Arrange
    const h = host();
    for (const id of ids(40, 'ended')) h.add(id);

    // Act
    const tick = await h.reaper.tick();

    // Assert
    should(tick.removed).equal(REAP_BATCH);
    should(h.told).have.length(REAP_BATCH * 2);
  });

  it('should not touch a ferret that was launched just now, nor one that is no longer ended', async () => {
    // Arrange
    const h = host();
    h.add('fresh');
    h.add('back');
    h.locks.markLaunch('fresh', h.now() - LAUNCH_GRACE_MS / 2);
    h.ended.delete('back');

    // Act
    await h.reaper.tick();

    // Assert
    should(h.told).deepEqual([]);
  });

  it('should wait for a launch that holds the ferret, then see it is no longer ended', async () => {
    // Arrange — the launch holds the ferret's lock; it will have started the ferret by the time it lets go
    const h = host();
    h.add('racing');
    let release = (): void => undefined;
    const launch = h.locks.run('racing', async () => await new Promise<void>(resolve => (release = resolve)));

    // Act
    const ticking = h.reaper.tick();
    await new Promise(resolve => setTimeout(resolve, 5));
    h.ended.delete('racing');
    release();
    await launch;
    await ticking;

    // Assert
    should(h.told).deepEqual([]);
  });

  it('should try a refused removal again later, not on every tick', async () => {
    // Arrange
    const h = host({ refuse: true });
    h.add('stuck');

    // Act
    await h.reaper.tick();
    await h.reaper.tick();
    const asked = h.told.length;
    h.advance(6 * 60_000);
    await h.reaper.tick();

    // Assert
    should([asked, h.told.length]).deepEqual([1, 2]);
  });

  it('should leave a slice whose systemctl call throws, and say why', async () => {
    // Arrange
    const h = host({ throws: true });
    h.add('broken');

    // Act
    const tick = await h.reaper.tick();

    // Assert
    should(tick).deepEqual({ removed: 0, left: 1 });
    should(h.warned).deepEqual(['could not remove the limits slice of an ended ferret: systemctl is not installed']);
  });

  it('should not let a failed act on a ferret block the next one', async () => {
    // Arrange
    const locks = new FerretLocks();

    // Act
    const failed = locks.run('one', async () => {
      throw new Error('invented failure');
    });
    const next = locks.run('one', async () => 'ran');

    // Assert
    await should(failed).be.rejectedWith('invented failure');
    should(await next).equal('ran');
  });
});

describe('a launch and the reaper of the same ferret', () => {
  it('should hold the ferret’s lock while it prepares the slice, and date the launch', async () => {
    // Arrange — the first systemctl call of the launch is held open
    const locks = new FerretLocks();
    let release = (): void => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    let sawLockHeld = false;
    const planner = new CgroupLaunchPlanner({
      limits: async () => ({}),
      host: {
        platform: 'linux',
        unifiedHierarchy: true,
        cpus: 8,
        physicalBytes: 64 * 1024 ** 3,
        memoryCeilingBytes: 48 * 1024 ** 3,
        ceilingSource: 'test',
        swapBytes: 0,
      },
      commands: {
        execute: async () => {
          sawLockHeld = true;
          await held;
          return { code: 0, stdout: '', stderr: '' };
        },
      },
      sessions: { facts: async () => ({}) },
      enforcement: new EnforcementRuntime(
        async () => ({ kind: 'cgroups', ionice: true }),
        () => 0,
      ),
      nonce: () => 'n0nce',
      locks,
      now: () => 777,
    });

    // Act
    const planning = planner.command('one', ['claude']);
    await new Promise(resolve => setTimeout(resolve, 5));
    let reaped = false;
    const reaping = locks.run('one', async () => {
      reaped = true;
    });
    await new Promise(resolve => setTimeout(resolve, 5));
    const whileHeld = reaped;
    release();
    await planning;
    await reaping;

    // Assert
    should([sawLockHeld, whileHeld, reaped, locks.launchedAt('one')]).deepEqual([true, false, true, 777]);
  });
});
