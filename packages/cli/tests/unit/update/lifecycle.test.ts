import { expect, test } from 'bun:test';
import { resolveDaemonLayout } from '../../../src/lib/daemon/layout.ts';
import type {
  DetachedLaunch,
  IDaemonProcessPort,
  IServiceFilePort,
  IStateHomeClaimPort,
  INixGcRootPort,
  LocalUpdateHealth,
} from '../../../src/lib/daemon/ports.ts';
import { DirectSupervisor, LaunchdSupervisor, SystemdSupervisor } from '../../../src/lib/daemon/supervisor.ts';
import type { RestartFacts } from '../../../src/lib/daemon/restart-bind.ts';
import { UpdateLifecycle } from '../../../src/lib/update/lifecycle.ts';
import { CapturedOutput, SteppingClock } from './support.ts';

interface HarnessOptions {
  /** A host with no service manager at all. */
  readonly withoutService?: boolean;
  /** What the Nix port answers; the real path of an executable defaults to itself. */
  readonly nix?: Partial<INixGcRootPort>;
  /** How many signals the daemon ignores before it goes down. */
  readonly ignoreSignals?: number;
  /** What a restart knows about where a direct daemon binds. */
  readonly facts?: RestartFacts;
  /** The daemon runs but answers nothing on `/healthz` (a job the manager still reports as running). */
  readonly silent?: boolean;
  /** ANOTHER home's daemon (this pid) answers whenever this home's own daemon does not: the address fell back to it. */
  readonly foreignAnswers?: number;
  /** What answers at exactly the saved address (an old build with no run record); absent: nothing asked there. */
  readonly answersAt?: { readonly pid: number; readonly version: string };
  /** The process a start launches is a launcher (this pid) that started `fyd` as its child. */
  readonly launcherPid?: number;
  /** Something keeps the port a restart would move to from being bound: `true` is a taken port, a string the reason. */
  readonly portTaken?: boolean | string;
  /** A service manager that reports the unit stopped once its daemon is down (the default keeps saying active). */
  readonly inactiveWhenDown?: boolean;
  /** launchd: the job stays loaded and reports a crash between two starts (`waiting`, killed by a signal) once its daemon is down. */
  readonly crashLoop?: boolean;
  /**
   * launchd: what `bootout` does when the job is asked to stop. `vanishes`: the job had unloaded itself in between and
   * nothing answers any more; `vanishes-answering`: it unloaded but a daemon still answers; `refuses`: it stays loaded.
   */
  readonly bootout?: 'vanishes' | 'vanishes-answering' | 'refuses';
}

function harness(platform: 'linux' | 'darwin', options: HarnessOptions = {}) {
  const layout = resolveDaemonLayout({
    platform,
    homeDirectory: '/fake/user',
    stateHome: '/fake/fy',
    configHome: '/fake/config',
    stateDirectory: '/fake/state',
    runtimeDirectory: '/fake/run',
    userId: 1234,
    daemonName: 'fyd',
    product: 'ferretry',
    searchPath: '/fake/bin',
  });
  const disk = new Map<string, string>();
  const ran: string[][] = [];
  const signals: number[] = [];
  const launches: DetachedLaunch[] = [];
  /** Every bind looked at before a stop. */
  const looks: string[] = [];
  let current: LocalUpdateHealth | undefined = { protocol: 1, version: '5.0.0', pid: 4321 };
  let serves = true;
  let ignored = options.ignoreSignals ?? 0;
  let launchdRunning = true;
  const processes: IDaemonProcessPort = {
    run: async argv => {
      ran.push([...argv]);
      if (argv[0] === 'launchctl') {
        if (argv.includes('print')) {
          if (launchdRunning && options.crashLoop === true && current === undefined)
            return { code: 0, stdout: 'state = waiting\nlast terminating signal = Aborted: 6', stderr: '' };
          return launchdRunning
            ? { code: 0, stdout: `state = running\npid = ${current?.pid ?? 4322}`, stderr: '' }
            : { code: 113, stdout: '', stderr: 'Could not find service' };
        }
        if (argv.includes('bootout')) {
          if (options.bootout === 'refuses')
            return { code: 5, stdout: '', stderr: 'Boot-out failed: Input/output error' };
          if (options.bootout === 'vanishes' || options.bootout === 'vanishes-answering') {
            launchdRunning = false;
            if (options.bootout === 'vanishes') current = undefined;
            return { code: 113, stdout: '', stderr: 'Boot-out failed: No such process' };
          }
          if (!launchdRunning) return { code: 113, stdout: '', stderr: 'Boot-out failed: No such process' };
          launchdRunning = false;
        }
        if (argv.includes('bootstrap')) launchdRunning = true;
      }
      if (argv.includes('stop') || argv.includes('bootout')) current = undefined;
      if (argv.includes('start') || argv.includes('restart') || argv.includes('bootstrap'))
        current = { protocol: 1, version: '5.0.1', pid: 4322 };
      const active = options.inactiveWhenDown === true && current === undefined ? 'inactive' : 'active';
      return { code: 0, stdout: `LoadState=loaded\nActiveState=${active}\nMainPID=${current?.pid ?? 0}`, stderr: '' };
    },
    spawnDetached: async launch => {
      launches.push(launch);
      current = { protocol: 1, version: '5.0.1', pid: 4322 };
      return { pid: options.launcherPid ?? 4322 };
    },
    signal: pid => {
      signals.push(pid);
      if (ignored > 0) ignored -= 1;
      else current = undefined;
      return true;
    },
    alive: pid => current !== undefined && (pid === current.pid || pid === options.launcherPid),
    identify: async () => (current === undefined ? undefined : 'start-A'),
    holdsOpen: async (_pid, path) => {
      expect(path).toBe('/fake/fy/run/daemon.lock');
      return serves;
    },
  };
  const files: IServiceFilePort = {
    exists: async path => disk.has(path),
    read: async path => disk.get(path),
    writePrivate: async (path, value) => {
      disk.set(path, value);
    },
    remove: async path => {
      disk.delete(path);
    },
    ensureDirectory: async () => {},
  };
  const claims: IStateHomeClaimPort = { claim: async () => {}, inspect: async () => 'claimed' };
  const service =
    platform === 'linux'
      ? new SystemdSupervisor(layout, processes, files, claims)
      : new LaunchdSupervisor(layout, processes, files, claims);
  const direct = new DirectSupervisor(layout, processes, files, claims);
  const locks: string[] = [];
  let releases = 0;
  const out = new CapturedOutput();
  const lifecycle = new UpdateLifecycle({
    layout,
    service: options.withoutService === true ? undefined : service,
    direct,
    locks: {
      acquire: async request => {
        locks.push(request.lockPath);
        return {
          release: async () => {
            releases++;
            return undefined;
          },
        };
      },
    },
    nix: { realPath: async path => path, pin: async () => undefined, release: async () => {}, ...options.nix },
    clock: new SteppingClock(1000),
    out,
    installed: () => ({ path: '/fake/bin/fyd', source: 'PATH', version: '5.0.1' }),
    versionOf: () => '5.0.1',
    executable: () => true,
    health: async () =>
      options.silent === true
        ? undefined
        : (current ??
          (options.foreignAnswers === undefined
            ? undefined
            : { protocol: 1, version: '5.0.0', pid: options.foreignAnswers })),
    ...(options.answersAt === undefined
      ? {}
      : {
          healthAt: async () => ({ protocol: 1 as const, ...(options.answersAt as { pid: number; version: string }) }),
        }),
    verifyIsolated: async (path, version, timeoutMs) => {
      ran.push([path, version, String(timeoutMs)]);
    },
    ...(options.facts === undefined
      ? {}
      : {
          // A run record of pid 4321 is the serving daemon's own: it follows the daemon that serves now (4322 once a
          // restart started one). Any other pid is a record of some other daemon.
          restartFacts: async () => {
            const facts = options.facts as RestartFacts;
            const record = facts.recorded;
            if (record === undefined) return facts;
            return {
              ...facts,
              recorded: { ...record, pid: record.pid === 4321 ? (current?.pid ?? 4321) : record.pid },
            };
          },
          portProblem: async (host: string, port: number) => {
            looks.push(`${host}:${String(port)}`);
            if (options.portTaken === undefined || options.portTaken === false) return undefined;
            return options.portTaken === true ? 'is already in use by another process' : options.portTaken;
          },
        }),
  });
  return {
    layout,
    disk,
    ran,
    signals,
    launches,
    looks,
    service,
    out,
    lifecycle,
    locks,
    releases: () => releases,
    foreign: () => {
      serves = false;
    },
    unload: (orphan: boolean) => {
      launchdRunning = false;
      if (!orphan) current = undefined;
    },
    health: () => current,
    /** The daemon process is gone (between two starts); a loaded job stays. */
    down: () => {
      current = undefined;
    },
  };
}

test('the lifecycle delegates isolated verification without touching a service', async () => {
  const h = harness('linux');
  await h.lifecycle.verifyIsolated('/new/fyd', '5.0.1', 1000);
  expect(h.ran).toEqual([['/new/fyd', '5.0.1', '1000']]);
});

test('the copied systemd adapter rewrites the service for the installed binary and restarts it, under lifecycle claims', async () => {
  const h = harness('linux');
  await h.service.install('/fake/bin/old-fyd');
  h.ran.length = 0;
  await h.lifecycle.restart();
  expect(h.disk.get(h.layout.systemdUnitFile)).toContain('/fake/bin/fyd');
  expect(h.ran).toEqual([
    [
      'systemctl',
      '--user',
      'show',
      'fyd.service',
      '--property=LoadState',
      '--property=ActiveState',
      '--property=MainPID',
    ],
    ['systemctl', '--user', 'daemon-reload'],
    ['systemctl', '--user', 'restart', 'fyd.service'],
  ]);
  expect(h.locks).toEqual([...h.layout.lifecycleLocks]);
  expect(h.releases()).toBe(h.locks.length);
});

test.each([true, false])('launchd restart skips stop on an unloaded job and starts it (orphan=%s)', async orphan => {
  const h = harness('darwin');
  await h.service.install('/fake/bin/old-fyd');
  h.unload(orphan);
  h.ran.length = 0;
  await h.lifecycle.restart();
  expect(h.signals).toEqual(orphan ? [4322] : []);
  // start's reload tolerates one failed bootout; a stop before that would throw and prevent bootstrap.
  expect(h.ran.filter(argv => argv.includes('bootout'))).toHaveLength(1);
  expect(h.ran.at(-1)).toEqual(['launchctl', 'bootstrap', 'gui/1234', h.layout.launchAgentFile]);
  expect(h.health()).toEqual({ protocol: 1, version: '5.0.1', pid: 4322 });
  expect(h.releases()).toBe(h.locks.length);
});

test('the copied launchd adapter installs the new profile path by writing and reloading its definition', async () => {
  const h = harness('darwin');
  await h.lifecycle.installAt('/fake/profile/bin/fyd');
  expect(h.disk.get(h.layout.launchAgentFile)).toContain('/fake/profile/bin/fyd');
  expect(h.ran.at(-2)).toEqual(['launchctl', 'bootout', 'gui/1234/com.ferretry.fyd']);
  expect(h.ran.at(-1)).toEqual(['launchctl', 'bootstrap', 'gui/1234', h.layout.launchAgentFile]);
  expect(h.releases()).toBe(h.locks.length);
});

test('a forwarded daemon pid never becomes a local signal or service rewrite', async () => {
  const h = harness('linux');
  h.foreign();
  await expect(h.lifecycle.restart()).rejects.toThrow('does not hold');
  expect(h.signals).toEqual([]);
  expect(h.disk.size).toBe(0);
  expect(h.releases()).toBe(h.locks.length);
});

test('the copied service ownership check refuses a unit for another FY_HOME before changing it', async () => {
  const h = harness('linux');
  await h.service.install('/fake/bin/old-fyd');
  const original = h.disk.get(h.layout.systemdUnitFile)?.replace('/fake/fy', '/other/fy') as string;
  h.disk.set(h.layout.systemdUnitFile, original);
  h.ran.length = 0;
  await expect(h.lifecycle.restart()).rejects.toThrow('not /fake/fy');
  expect(h.ran).toEqual([]);
  expect(h.disk.get(h.layout.systemdUnitFile)).toBe(original);
});

test('a definition macOS would throttle is named, and one that is fine, absent or unreadable is not', async () => {
  const h = harness('darwin');
  expect(await h.lifecycle.staleDefinition()).toBeUndefined();
  await h.service.install('/fake/bin/fyd');
  expect(await h.lifecycle.staleDefinition()).toBeUndefined();
  h.disk.set(
    h.layout.launchAgentFile,
    h.disk.get(h.layout.launchAgentFile)?.replace('Interactive', 'Background') ?? '',
  );
  expect(await h.lifecycle.staleDefinition()).toBe('launchd ProcessType is not Interactive');
  expect(await harness('linux', { withoutService: true }).lifecycle.staleDefinition()).toBeUndefined();
});

test('an executable from the Nix store is pinned, and a pin that fails is warned about, not fatal', async () => {
  const store = `/nix/store/${'a'.repeat(32)}-ferretry`;
  const pinned: string[][] = [];
  const h = harness('linux', {
    nix: {
      realPath: async () => `${store}/bin/fyd`,
      pin: async (path, root) => {
        pinned.push([path, root]);
        return 'nix-store could not add the root';
      },
    },
  });
  await h.lifecycle.installAt('/fake/profile/bin/fyd');
  expect(pinned).toEqual([[store, h.layout.nixGcRoot]]);
  expect(h.out.text).toContain('warn: nix-store could not add the root');
  expect(h.disk.get(h.layout.systemdUnitFile)).toContain('/fake/profile/bin/fyd');
});

test('installing with no service manager on this host is refused as unsupported', async () => {
  const h = harness('linux', { withoutService: true });
  await expect(h.lifecycle.installAt('/fake/bin/fyd')).rejects.toThrow('service install supports launchd on macOS');
  expect(h.releases()).toBe(h.locks.length);
});

test('an install that finds an orphan daemon stops it, pressing harder when it ignores the first signal', async () => {
  const h = harness('darwin', { ignoreSignals: 1 });
  await h.service.install('/fake/bin/old-fyd');
  h.unload(true);
  await h.lifecycle.installAt('/fake/profile/bin/fyd');
  expect(h.signals).toEqual([4322, 4322]);
});

test('an install gives up, starting nothing, when the orphan daemon never goes down', async () => {
  const h = harness('darwin', { ignoreSignals: 1_000 });
  await h.service.install('/fake/bin/old-fyd');
  h.unload(true);
  h.ran.length = 0;
  await expect(h.lifecycle.installAt('/fake/profile/bin/fyd')).rejects.toThrow(
    'the daemon did not stop; nothing else was started',
  );
  expect(h.ran.filter(argv => argv.includes('bootstrap'))).toEqual([]);
  expect(h.releases()).toBe(h.locks.length);
});

const FACTS = { shellPort: undefined, homePort: undefined } as const;
const DIRECT = { withoutService: true } as const;

test('an update or rollback restarts a direct daemon on the port it had, like fy daemon restart', async () => {
  const h = harness('linux', {
    ...DIRECT,
    facts: { ...FACTS, recorded: { host: '127.0.0.1', port: 7873, pid: 4321 } },
  });
  await h.lifecycle.restart();
  expect(h.launches[0]?.argv).toEqual(['/fake/bin/fyd', '--port', '7873']);
  expect('FY_PORT' in (h.launches[0]?.environment ?? {})).toBe(false);
});

test('a direct daemon on the daemon’s own default is named too, and a daemon with no facts is started as before', async () => {
  const h = harness('linux', {
    ...DIRECT,
    facts: { ...FACTS, recorded: { host: '127.0.0.1', port: 7457, pid: 4321 } },
  });
  await h.lifecycle.restart();
  expect('FY_PORT' in (h.launches[0]?.environment ?? {})).toBe(false);
  expect(h.launches[0]?.argv).toEqual(['/fake/bin/fyd', '--port', '7457']);
  const bare = harness('linux', DIRECT);
  await bare.lifecycle.restart();
  expect(bare.launches[0]?.argv).toEqual(['/fake/bin/fyd']);
});

test('the way BACK of a failed update goes to the address read before the first stop, when nothing answers any more', async () => {
  const h = harness('linux', {
    ...DIRECT,
    portTaken: true,
    // The shell and the configuration name other ports now; the old daemon's own address is what counts on the way back.
    facts: { shellPort: '9000', homePort: 9100, recorded: undefined },
  });
  h.unload(false);
  expect(h.health()).toBeUndefined();
  await h.lifecycle.restart({ returnTo: { host: '0.0.0.0', port: 7873, pid: 4321 } });
  expect(h.launches[0]?.argv).toEqual(['/fake/bin/fyd', '--port', '7873', '--host', '0.0.0.0']);
  expect(h.launches[0]?.environment.FY_PORT).toBeUndefined();
  // Nothing is moving, so no port is looked at: the old address is the one the daemon had.
  expect(h.looks).toEqual([]);
});

test('the address of the very process about to be stopped is handed out inside the claim, before the stop, even when the restart is refused', async () => {
  const seen: (object | undefined)[] = [];
  const own = harness('linux', {
    ...DIRECT,
    facts: { ...FACTS, recorded: { host: '0.0.0.0', port: 7873, pid: 4321 } },
  });
  const handle = await own.lifecycle.restart({ onIncumbent: bind => seen.push(bind) });
  expect(seen).toEqual([{ host: '0.0.0.0', port: 7873, pid: 4321 }]);
  expect(handle?.pid).toBe(4322);
  const other = harness('linux', {
    ...DIRECT,
    facts: { ...FACTS, recorded: { host: '0.0.0.0', port: 7873, pid: 99 } },
  });
  await other.lifecycle.restart({ onIncumbent: bind => seen.push(bind) });
  expect(seen[1]).toBeUndefined();
  const refused = harness('linux', {
    ...DIRECT,
    facts: { shellPort: 'abc', homePort: undefined, recorded: { host: '127.0.0.1', port: 7873, pid: 4321 } },
  });
  await expect(refused.lifecycle.restart({ onIncumbent: bind => seen.push(bind) })).rejects.toThrow(
    'is not a port number',
  );
  expect(seen[2]).toEqual({ host: '127.0.0.1', port: 7873, pid: 4321 });
  expect(refused.signals).toEqual([]);
});

test('a service-managed restart launches nothing by hand and hands out no handle', async () => {
  const h = harness('linux', {});
  await h.service.install('/fake/bin/old-fyd');
  expect(await h.lifecycle.restart()).toBeUndefined();
});

test('the old daemon is gone when THAT PROCESS has ended, whoever answers at its address meanwhile', async () => {
  // Two homes, the home not named: the old daemon and its record are gone and another home's daemon answers at the
  // fallback address. The wait follows the old process, so the restart goes on and starts the new one.
  const h = harness('linux', {
    ...DIRECT,
    foreignAnswers: 9999,
    facts: { ...FACTS, recorded: { host: '127.0.0.1', port: 7873, pid: 4321 } },
  });
  await h.lifecycle.restart();
  expect(h.signals).toEqual([4321]);
  expect(h.launches[0]?.argv).toEqual(['/fake/bin/fyd', '--port', '7873']);
});

test('what serves is judged by the process a start launched: its pid and start identity, not who answers where', async () => {
  const h = harness('linux', {
    ...DIRECT,
    facts: { ...FACTS, recorded: { host: '127.0.0.1', port: 7873, pid: 4321 } },
  });
  const launched = await h.lifecycle.restart();
  expect((await h.lifecycle.probe(launched))?.pid).toBe(4322);
  // Another process on the address (a second child of the same home, a pid used again) is not the one launched.
  expect(await h.lifecycle.probe({ pid: 5000 })).toBeUndefined();
  expect(await h.lifecycle.probe({ pid: 4322, identity: 'another start' })).toBeUndefined();
  expect((await h.lifecycle.probe({ pid: 4322, identity: 'start-A' }))?.pid).toBe(4322);
  // Without a launched process nothing is compared.
  expect((await h.lifecycle.probe())?.pid).toBe(4322);
  const gone = harness('linux', DIRECT);
  gone.unload(false);
  expect(await gone.lifecycle.probe({ pid: 1 })).toBeUndefined();
});

test('a launcher that starts fyd as its child is no failure: the home’s record names the daemon, the launcher lives', async () => {
  const h = harness('linux', {
    ...DIRECT,
    launcherPid: 4000,
    facts: { ...FACTS, recorded: { host: '127.0.0.1', port: 7873, pid: 4321 } },
  });
  const launched = await h.lifecycle.restart();
  expect(launched?.pid).toBe(4000);
  expect((await h.lifecycle.probe(launched))?.pid).toBe(4322);
  // The same answer is not accepted once the launcher is gone, or when no record names it.
  const noRecord = harness('linux', { ...DIRECT, launcherPid: 4000, facts: { ...FACTS, recorded: undefined } });
  expect(await noRecord.lifecycle.probe({ pid: 4000 })).toBeUndefined();
  const noFacts = harness('linux', { ...DIRECT, launcherPid: 4000 });
  expect(await noFacts.lifecycle.probe({ pid: 4000 })).toBeUndefined();
});

test('a launcher’s child is accepted at the SAVED address too: the home’s record names it while the launched process lives', async () => {
  const at = { host: '127.0.0.1', port: 7873, pid: 4321 };
  const h = harness('linux', {
    ...DIRECT,
    launcherPid: 4000,
    answersAt: { pid: 4322, version: '4.99.1' },
    facts: { ...FACTS, recorded: { host: '127.0.0.1', port: 7873, pid: 4322 } },
  });
  expect((await h.lifecycle.probe({ pid: 4000 }, at))?.pid).toBe(4322);
  // No record, or a record naming another pid: not it.
  const none = harness('linux', {
    ...DIRECT,
    launcherPid: 4000,
    answersAt: { pid: 4322, version: '4.99.1' },
    facts: { ...FACTS, recorded: undefined },
  });
  expect(await none.lifecycle.probe({ pid: 4000 }, at)).toBeUndefined();
  const other = harness('linux', {
    ...DIRECT,
    launcherPid: 4000,
    answersAt: { pid: 4322, version: '4.99.1' },
    facts: { ...FACTS, recorded: { host: '127.0.0.1', port: 7873, pid: 5555 } },
  });
  expect(await other.lifecycle.probe({ pid: 4000 }, at)).toBeUndefined();
  // The launcher is gone: nothing vouches for the answer.
  const gone = harness('linux', {
    ...DIRECT,
    launcherPid: 4000,
    answersAt: { pid: 4322, version: '4.99.1' },
    facts: { ...FACTS, recorded: { host: '127.0.0.1', port: 7873, pid: 4322 } },
  });
  gone.unload(false);
  expect(await gone.lifecycle.probe({ pid: 4000 }, at)).toBeUndefined();
});

test('an old build that writes no run record is asked at the SAVED address, never through the general lookup', async () => {
  const at = { host: '0.0.0.0', port: 7873, pid: 4321 };
  const h = harness('linux', { ...DIRECT, answersAt: { pid: 4322, version: '4.99.1' }, foreignAnswers: 9999 });
  h.unload(false);
  expect((await h.lifecycle.probe({ pid: 4322 }, at))?.version).toBe('4.99.1');
  // Another pid at that address is not the launched process, and no record is needed to say so.
  expect(await h.lifecycle.probe({ pid: 5000 }, at)).toBeUndefined();
  // Without the saved-address read the general lookup answers, here with another home's daemon.
  const plain = harness('linux', { ...DIRECT, foreignAnswers: 9999 });
  plain.unload(false);
  expect((await plain.lifecycle.probe(undefined, at))?.pid).toBe(9999);
  expect(await plain.lifecycle.probe({ pid: 4322 }, at)).toBeUndefined();
});

test('the way back looks at the live daemon first: A is tried BEFORE B is stopped; taken or denied, B keeps running', async () => {
  const live = { host: '127.0.0.1', port: 9000, pid: 4321 };
  const was = { host: '127.0.0.1', port: 7873, pid: 111 };
  for (const [portTaken, words] of [
    [true, 'is already in use by another process'],
    ['cannot be used: this user is not allowed to bind it', 'cannot be used: this user is not allowed to bind it'],
  ] as const) {
    const h = harness('linux', { ...DIRECT, portTaken, facts: { ...FACTS, recorded: live } });
    await expect(h.lifecycle.restart({ returnTo: was })).rejects.toThrow(
      `port 7873 (named by the daemon this update replaced) ${words}, so nothing was changed: fyd keeps running on port 9000`,
    );
    expect(h.looks).toEqual(['127.0.0.1:7873']);
    expect(h.signals).toEqual([]);
    expect(h.health()?.pid).toBe(4321);
  }
  // A is free: B is stopped and the old address is the one started. B on the same port as A is no move at all.
  const free = harness('linux', { ...DIRECT, facts: { ...FACTS, recorded: live } });
  await free.lifecycle.restart({ returnTo: was });
  expect(free.looks).toEqual(['127.0.0.1:7873']);
  expect(free.launches[0]?.argv).toEqual(['/fake/bin/fyd', '--port', '7873']);
  const same = harness('linux', { ...DIRECT, portTaken: true, facts: { ...FACTS, recorded: { ...live, port: 7873 } } });
  await same.lifecycle.restart({ returnTo: was });
  expect(same.looks).toEqual([]);
});

test('"the port moved" is said by the update only for a move that really happened, with what named it', async () => {
  const was = { host: '127.0.0.1', port: 7873, pid: 4321 };
  const named = harness('linux', {
    ...DIRECT,
    facts: { shellPort: '9000', homePort: undefined, recorded: { host: '127.0.0.1', port: 9000, pid: 4322 } },
  });
  expect(await named.lifecycle.movedFrom(was)).toBe('fyd port 7873 -> 9000 (named by FY_PORT in this shell)');
  const anyFree = harness('linux', {
    ...DIRECT,
    facts: { shellPort: '0', homePort: undefined, recorded: { host: '127.0.0.1', port: 41000, pid: 4322 } },
  });
  expect(await anyFree.lifecycle.movedFrom(was)).toBe('fyd port 7873 -> 41000');
  const same = harness('linux', {
    ...DIRECT,
    facts: { ...FACTS, recorded: { host: '127.0.0.1', port: 7873, pid: 4322 } },
  });
  expect(await same.lifecycle.movedFrom(was)).toBeUndefined();
  expect(await same.lifecycle.movedFrom(undefined)).toBeUndefined();
  expect(await harness('linux', DIRECT).lifecycle.movedFrom(was)).toBeUndefined();
  const gone = harness('linux', { ...DIRECT, facts: { ...FACTS, recorded: undefined } });
  expect(await gone.lifecycle.movedFrom(was)).toBeUndefined();
});

test('a shell FY_PORT that is no port is refused before anything is stopped', async () => {
  const h = harness('linux', {
    ...DIRECT,
    facts: { shellPort: 'abc', homePort: undefined, recorded: { host: '127.0.0.1', port: 7873, pid: 4321 } },
  });
  await expect(h.lifecycle.restart()).rejects.toThrow('FY_PORT "abc" is not a port number');
  expect(h.signals).toEqual([]);
  expect(h.launches).toEqual([]);
});

test('a bind that cannot work is refused before the stop, with the reason', async () => {
  const h = harness('linux', {
    ...DIRECT,
    portTaken: 'cannot be used: this user is not allowed to bind it',
    facts: { shellPort: '81', homePort: undefined, recorded: { host: '127.0.0.1', port: 7873, pid: 4321 } },
  });
  await expect(h.lifecycle.restart()).rejects.toThrow(
    'port 81 (named by FY_PORT in this shell) cannot be used: this user is not allowed to bind it, so nothing was changed',
  );
  expect(h.signals).toEqual([]);
  expect(h.looks).toEqual(['127.0.0.1:81']);
});

test('a restart that moves to a taken port stops nothing: the old daemon keeps serving', async () => {
  const h = harness('linux', {
    ...DIRECT,
    portTaken: true,
    facts: { shellPort: '9000', homePort: undefined, recorded: { host: '127.0.0.1', port: 7873, pid: 4321 } },
  });
  await expect(h.lifecycle.restart()).rejects.toThrow('port 9000 (named by FY_PORT in this shell) is already in use');
  expect(h.signals).toEqual([]);
  expect(h.launches).toEqual([]);
  expect(h.health()?.pid).toBe(4321);
});

test('a service-managed daemon that runs but answers nothing is stopped by its manager, and the stop ends when the manager says so', async () => {
  const h = harness('darwin', { silent: true });
  await h.service.install('/fake/bin/old-fyd');
  h.ran.length = 0;
  await h.lifecycle.restart();
  expect(h.ran.filter(argv => argv.includes('bootout')).length).toBeGreaterThan(0);
  expect(h.ran.at(-1)).toEqual(['launchctl', 'bootstrap', 'gui/1234', h.layout.launchAgentFile]);
});

test('a daemon its manager owns hands out no address for the way back: the manager decides where it returns', async () => {
  const h = harness('darwin', { facts: { ...FACTS, recorded: { host: '127.0.0.1', port: 7457, pid: 4321 } } });
  await h.service.install('/fake/bin/old-fyd');
  const seen: unknown[] = [];
  await h.lifecycle.restart({ onIncumbent: bind => seen.push(bind) });
  expect(seen).toEqual([]);
  expect(h.launches).toEqual([]);
});

test('a service-managed restart is untouched by what a direct one keeps', async () => {
  const h = harness('linux', {
    portTaken: true,
    facts: { shellPort: '9000', homePort: 9100, recorded: { host: '0.0.0.0', port: 7873, pid: 4321 } },
  });
  await h.service.install('/fake/bin/old-fyd');
  h.ran.length = 0;
  await h.lifecycle.restart();
  expect(h.launches).toEqual([]);
  expect(h.ran.some(argv => argv.includes('restart'))).toBe(true);
  expect(h.out.text).not.toContain('->');
});

test('a restart with afterStop under a service stops the unit first, runs the callback with nothing running, then restarts', async () => {
  const h = harness('linux', { inactiveWhenDown: true });
  await h.service.install('/fake/bin/old-fyd');
  h.ran.length = 0;
  const seen: { ran: string[]; running: boolean }[] = [];
  await h.lifecycle.restart({
    afterStop: async () => {
      seen.push({ ran: h.ran.map(argv => argv.join(' ')), running: h.health() !== undefined });
    },
  });
  expect(seen).toHaveLength(1);
  expect(seen[0]?.running).toBe(false);
  expect(seen[0]?.ran.some(line => line === 'systemctl --user stop fyd.service')).toBe(true);
  expect(seen[0]?.ran.some(line => line.includes('restart'))).toBe(false);
  expect(h.ran.at(-1)).toEqual(['systemctl', '--user', 'restart', 'fyd.service']);
});

test('a restart without afterStop under a service is still the one restart command', async () => {
  const h = harness('linux');
  await h.service.install('/fake/bin/old-fyd');
  h.ran.length = 0;
  await h.lifecycle.restart();
  expect(h.ran.some(argv => argv.includes('stop'))).toBe(false);
});

test('a direct daemon is stopped, afterStop runs with nothing running and nothing launched, then the new one starts', async () => {
  const h = harness('linux', { withoutService: true });
  const seen: { running: boolean; launched: number }[] = [];
  await h.lifecycle.restart({
    afterStop: async () => {
      seen.push({ running: h.health() !== undefined, launched: h.launches.length });
    },
  });
  expect(seen).toEqual([{ running: false, launched: 0 }]);
  expect(h.launches).toHaveLength(1);
});

test('an afterStop that throws starts nothing', async () => {
  const h = harness('linux', { withoutService: true });
  await expect(
    h.lifecycle.restart({
      afterStop: async () => {
        throw new Error('could not write the look');
      },
    }),
  ).rejects.toThrow('could not write the look');
  expect(h.launches).toEqual([]);
  expect(h.releases()).toBe(h.locks.length);
});

test('an install with afterStop stops the unit first and runs the callback before the definition is rewritten', async () => {
  const h = harness('linux', { inactiveWhenDown: true });
  await h.service.install('/fake/bin/old-fyd');
  h.ran.length = 0;
  const seen: string[][] = [];
  await h.lifecycle.installAt('/fake/profile/bin/fyd', {
    afterStop: async () => {
      seen.push(h.ran.map(argv => argv.join(' ')));
    },
  });
  expect(seen[0]?.some(line => line === 'systemctl --user stop fyd.service')).toBe(true);
  expect(seen[0]?.some(line => line.includes('enable'))).toBe(false);
  expect(h.disk.get(h.layout.systemdUnitFile)).toContain('/fake/profile/bin/fyd');
});

test('stopNew ends a direct daemon by its pid and starts nothing', async () => {
  const h = harness('linux', { withoutService: true });
  expect(await h.lifecycle.stopNew()).toEqual({ stopped: true });
  expect(h.signals).toEqual([4321]);
  expect(h.health()).toBeUndefined();
  expect(h.launches).toEqual([]);
});

test('stopNew ends the unit of a service and starts nothing', async () => {
  const h = harness('linux', { inactiveWhenDown: true });
  await h.service.install('/fake/bin/old-fyd');
  h.ran.length = 0;
  expect(await h.lifecycle.stopNew()).toEqual({ stopped: true });
  expect(h.ran.some(argv => argv.includes('stop'))).toBe(true);
  expect(h.ran.some(argv => argv.includes('restart') || argv.includes('start'))).toBe(false);
});

test('stopNew says why when the daemon never goes down, and what it would not touch stays', async () => {
  const h = harness('linux', { withoutService: true, ignoreSignals: 100 });
  const answer = await h.lifecycle.stopNew();
  expect(answer.stopped).toBe(false);
  expect(answer).toMatchObject({ why: expect.stringContaining('did not stop') });
  expect(h.releases()).toBe(h.locks.length);
});

test('stopNew refuses a daemon that is not this home’s: nothing is signalled', async () => {
  const h = harness('linux', { withoutService: true });
  h.foreign();
  const answer = await h.lifecycle.stopNew();
  expect(answer.stopped).toBe(false);
  expect(h.signals).toEqual([]);
});

test('launchd between two starts of a crashing build: the loaded job is asked to stop, whatever state it reports', async () => {
  const h = harness('darwin', { crashLoop: true });
  await h.service.install('/fake/bin/old-fyd');
  h.down();
  h.ran.length = 0;
  expect(await h.lifecycle.stopNew()).toEqual({ stopped: true });
  expect(h.ran.some(argv => argv.includes('bootout'))).toBe(true);
  // Unloaded: launchd cannot start the build again while it is looked at.
  const print = await h.service.inspect();
  expect(print.loaded).toBe(false);
});

test('launchd with the job not loaded is stopped, and nothing is asked of it', async () => {
  const h = harness('darwin');
  await h.service.install('/fake/bin/old-fyd');
  h.unload(false);
  h.ran.length = 0;
  expect(await h.lifecycle.stopNew()).toEqual({ stopped: true });
  expect(h.ran.some(argv => argv.includes('bootout'))).toBe(false);
});

test('a direct daemon: a start was made, no pid is known and nothing answers: not proved, never "stopped"', async () => {
  const h = harness('linux', { withoutService: true });
  h.unload(false);
  const answer = await h.lifecycle.stopNew({});
  expect(answer.stopped).toBe(false);
  expect(answer).toMatchObject({ why: expect.stringContaining('not proved stopped') });
  expect(h.signals).toEqual([]);
});

test('a direct daemon: nothing was ever started and nothing answers: there is nothing to stop', async () => {
  const h = harness('linux', { withoutService: true });
  h.unload(false);
  expect(await h.lifecycle.stopNew()).toEqual({ stopped: true });
  expect(h.signals).toEqual([]);
});

test('a direct daemon: the process a start launched is gone and nothing answers: proved, nothing is signalled', async () => {
  const h = harness('linux', { withoutService: true });
  h.unload(false);
  expect(await h.lifecycle.stopNew({ pid: 4999 })).toEqual({ stopped: true });
  expect(h.signals).toEqual([]);
});

test('a direct daemon that answers is stopped by the pid it reports, even when the process a start launched is another', async () => {
  const h = harness('linux', { withoutService: true });
  const answer = await h.lifecycle.stopNew({ pid: 4999 });
  expect(answer.stopped).toBe(true);
  expect(h.signals).toEqual([4321]);
});

test('launchd: a job that unloaded itself between the look and the stop is stopped when nothing answers any more', async () => {
  const h = harness('darwin', { bootout: 'vanishes' });
  await h.service.install('/fake/bin/old-fyd');
  expect(await h.lifecycle.stopNew()).toEqual({ stopped: true });
});

test('launchd: a job that unloaded itself while a daemon still answers is not proved stopped', async () => {
  const h = harness('darwin', { bootout: 'vanishes-answering' });
  await h.service.install('/fake/bin/old-fyd');
  const answer = await h.lifecycle.stopNew();
  expect(answer.stopped).toBe(false);
  expect(answer).toMatchObject({ why: expect.any(String) });
});

test('launchd: a job that stays loaded when it is asked to stop is not proved stopped, and the reason is said', async () => {
  const h = harness('darwin', { bootout: 'refuses' });
  await h.service.install('/fake/bin/old-fyd');
  const answer = await h.lifecycle.stopNew();
  expect(answer.stopped).toBe(false);
  expect(answer).toMatchObject({ why: expect.stringContaining('Input/output error') });
});
