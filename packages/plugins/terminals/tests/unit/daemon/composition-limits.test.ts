import { unarmedHostFacts } from '../../support/daemon/host-facts.ts';
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import type { LimitsFile } from '@ferretry/core-ferrets/contract';
import { ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import * as hostFacts from '../../../daemon/adapters/cgroups/host-facts.ts';
import * as hostFs from '../../../daemon/adapters/host/fs.ts';
import { ProcPaneProcesses } from '../../../daemon/adapters/cgroups/proc-pane-processes.ts';
import { ProcCgroupPlacements } from '../../../daemon/adapters/cgroups/proc-placements.ts';
import { RunnerCgroupPaneLedger } from '../../../daemon/adapters/cgroups/runner-pane-ledger.ts';
import { SpawnCgroupCommands } from '../../../daemon/adapters/cgroups/spawn-cgroup-commands.ts';
import { buildTerminals } from '../../../daemon/index.ts';
import {
  agentScopeName,
  CgroupLaunchPlanner,
  EnforcementRuntime,
  FleetMemoryWatcher,
  PanePlacementGuard,
} from '../../../daemon/lib/cgroups/index.ts';
import { GIBIBYTE, LimitsViewSchema } from '../../../daemon/lib/protocol/limits.ts';
import * as processesModule from '../../../daemon/processes.ts';
import { TerminalsPort } from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';
import { ALL_ON, fakeFerrets, fakeVault, FERRET, ScriptedTmux } from '../../support/daemon/half.ts';

// The daemon names the user manager's bus to `busctl` from its own environment, which a CI runner may not have.
const BUS = process.env.DBUS_SESSION_BUS_ADDRESS;
beforeEach(() => {
  process.env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=/run/user/1000/bus';
});
afterEach(() => {
  mock.restore();
  if (BUS === undefined) delete process.env.DBUS_SESSION_BUS_ADDRESS;
  else process.env.DBUS_SESSION_BUS_ADDRESS = BUS;
});

async function subject(
  effectiveLimits?: () => Promise<LimitsFile>,
  platform = 'linux',
  tmuxAnswer?: ConstructorParameters<typeof ScriptedTmux>[0],
  ownCgroup?: string,
  mayTouch?: (caller: string, target: string) => boolean,
) {
  spyOn(hostFacts, 'hostCgroupFacts').mockResolvedValue({
    platform,
    unifiedHierarchy: platform === 'linux',
    cpus: 4,
    physicalBytes: 8 * GIBIBYTE,
    memoryCeilingBytes: 8 * GIBIBYTE,
    ceilingSource: 'fixture',
    swapBytes: 0,
    ...(ownCgroup === undefined ? {} : { ownCgroup }),
  });
  const commands: { program: string; args: readonly string[] }[] = [];
  const tmux = new ScriptedTmux(tmuxAnswer);
  let caller: 'ferret' | 'owner' = 'ferret';
  const ferrets = fakeFerrets();
  if (effectiveLimits !== undefined) ferrets.effectiveLimits = effectiveLimits;
  if (mayTouch !== undefined) ferrets.mayTouch = mayTouch;
  const plugin = implementDaemon(manifest, {
    build: ctx =>
      buildTerminals(ctx, { realPath: async path => path, tmux, socketPath: '/fixture/state/terminals/tmux.sock' }),
  });
  const host = await testHost({
    hostFacts: unarmedHostFacts,
    plugins: [plugin],
    fakes: { ferrets, vault: fakeVault([]) },
    uses: { agentControl: ALL_ON },
    gate: new StandInAdmission(() => (caller === 'ferret' ? ferretStanding(FERRET) : ownerStanding())),
    spawn: (program, args) => {
      commands.push({ program, args });
      return { exitCode: 0, signal: null, stdout: '', stderr: '' };
    },
  });
  return {
    host,
    tmux,
    commands,
    asOwner: () => {
      caller = 'owner';
    },
    asFerret: () => {
      caller = 'ferret';
    },
  };
}

/** The route a ferret reads through the whole daemon: it sees the rows of itself and its helper, and no other ferret's. */
it('should show a ferret only its own and its helper’s rows on GET /v1/cgroups/config', async () => {
  const HELPER = 'f-helper';
  const OTHER = 'f-other';
  spyOn(FleetMemoryWatcher.prototype, 'state').mockResolvedValue({
    throttled: [FERRET, HELPER, OTHER].map(sessionId => ({ sessionId, callsign: `name-of-${sessionId}` })),
    fleetSlowed: false,
    killed: [FERRET, HELPER, OTHER, undefined].map(sessionId => ({ sessionId, at: '2026-12-22T01:00:00.000Z' })),
    overBudget: [],
  });
  const { host } = await subject(
    undefined,
    'linux',
    undefined,
    undefined,
    (caller, target) => caller === target || target === HELPER,
  );

  const response = await host.request('GET', '/v1/cgroups/config');

  expect(response.status).toBe(200);
  const view = LimitsViewSchema.parse(JSON.parse(response.body));
  expect(view.throttled.map(row => row.sessionId)).toEqual([FERRET, HELPER]);
  expect(view.killed.map(row => row.sessionId)).toEqual([FERRET, HELPER]);
  expect(response.body).not.toContain(OTHER);
  await host.stop();
});

/** From the look after a start to the page: programs that could not follow their pane are a warning, and a ferret reads of its own only. */
it('should warn on GET /v1/cgroups/config of programs that run outside their ferret’s limit', async () => {
  const OTHER = 'f-other';
  spyOn(ProcPaneProcesses.prototype, 'identity').mockImplementation(async pid => ({
    ppid: 1,
    start: String(pid),
    comm: 'x',
  }));
  spyOn(PanePlacementGuard.prototype, 'check').mockImplementation(async ({ ferret }) => ({
    kind: 'moved',
    scope: `${ferret}-new.scope`,
    left: {
      line: 'stayed in the old group',
      programs: ferret === OTHER ? [{ pid: 7, start: '7' }] : [5, 6].map(pid => ({ pid, start: String(pid) })),
    },
  }));
  const build = spyOn(processesModule, 'buildProcesses');
  const { host, asOwner } = await subject(
    undefined,
    'linux',
    undefined,
    undefined,
    (caller, target) => caller === target,
  );
  const built = build.mock.results[0]?.value as ReturnType<typeof processesModule.buildProcesses> | undefined;
  if (built === undefined) throw new Error('the processes were not built');
  for (const ferret of [FERRET, OTHER])
    expect(
      await built.guardPane(ferret, 5000, [
        'systemd-run',
        '--user',
        '--scope',
        `--unit=${agentScopeName(ferret, 'n1')}`,
        '--slice=ferret.slice',
        '--',
        'x',
      ]),
    ).toBe(`${ferret}-new.scope`);

  const outside = async () =>
    LimitsViewSchema.parse(JSON.parse((await host.request('GET', '/v1/cgroups/config')).body)).warnings.filter(line =>
      line.includes('outside'),
    );
  const own = await outside();
  asOwner();

  expect(own).toHaveLength(1);
  expect(own[0]).toStartWith('2 programs of ');
  expect(await outside()).toHaveLength(2);
  await host.stop();
});

const launched = (calls: (readonly string[])[]) => {
  const argv = calls.findLast(call => call[0] === 'new-session') ?? [];
  const from = argv.indexOf('-y') + 2;
  // Behind the size stands the one variable every terminal gets, its own name.
  expect(argv[from]).toBe('-e');
  expect(argv[from + 1]).toMatch(new RegExp(`^FY_TERMINAL=[^/]+/${FERRET}/[0-9a-f]{12}$`, 'u'));
  return argv.slice(from + 2, argv.indexOf(';'));
};

describe('production Terminals resource composition', () => {
  it('passes the agent opener and terminal launch kind through the default runtime and uses the limited argv', async () => {
    const command = spyOn(CgroupLaunchPlanner.prototype, 'command').mockImplementation(async (_ferret, argv) => [
      'limited-shell',
      ...argv,
    ]);
    const { host, tmux } = await subject();

    const result = await host.tool('terminal_open', { name: 'dev' });

    expect(result.isError).not.toBe(true);
    expect(command).toHaveBeenCalledTimes(1);
    expect(command.mock.calls[0]?.[0]).toBe(FERRET);
    expect(command.mock.calls[0]?.[2]).toEqual({ terminal: true });
    expect(launched(tmux.calls)[0]).toBe('limited-shell');
    expect(launched(tmux.calls).at(-1)).toBe('-l');
    await host.stop();
  });

  it('keeps person-opened shells exempt from the planner', async () => {
    // A `choom` that works; no real program is asked.
    spyOn(SpawnCgroupCommands.prototype, 'execute').mockResolvedValue({ code: 0, stdout: '', stderr: '' });
    const command = spyOn(CgroupLaunchPlanner.prototype, 'command');
    const { host, tmux, asOwner } = await subject();
    asOwner();

    const result = await host.request('POST', `/v1/ferrets/${FERRET}/terminals`, { body: {} });

    expect(result.status).toBe(201);
    expect(command).not.toHaveBeenCalled();
    // No limit and no scope: only its place in the end order, after the ferrets and before the daemon.
    const shell = launched(tmux.calls);
    expect(shell.slice(0, 4)).toEqual(['choom', '-n', '500', '--']);
    expect(shell).toHaveLength(6);
    expect(shell.at(-1)).toBe('-l');
    await host.stop();
  });

  it('reads the effective lower caps afresh for launches, the status view and the memory watcher', async () => {
    let config: LimitsFile = {
      enabled: true,
      ionice: false,
      fleet: { memoryHigh: '1G', memoryMax: '2G' },
      perFerret: { memoryHigh: '256M', memoryMax: '512M' },
    };
    const read = mock(async () => config);
    // Fixture enforcement: no real system manager is involved.
    spyOn(EnforcementRuntime.prototype, 'current').mockResolvedValue({ kind: 'cgroups', ionice: false });
    const execute = spyOn(SpawnCgroupCommands.prototype, 'execute').mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: '',
    });
    const tick = spyOn(FleetMemoryWatcher.prototype, 'tickLinux').mockResolvedValue(undefined);
    const { host, tmux, asOwner, asFerret } = await subject(read);

    const opened = await host.tool('terminal_open', { name: 'dev' });
    expect(opened.isError).not.toBe(true);
    expect(execute.mock.calls.some(([args]) => args.includes('MemoryHigh=1073741824'))).toBe(true);
    expect(execute.mock.calls.some(([args]) => args.includes('MemoryMax=536870912'))).toBe(true);

    asOwner();
    const response = await host.request('GET', '/v1/cgroups/config');
    expect(response.status).toBe(200);
    const view = LimitsViewSchema.parse(JSON.parse(response.body));
    expect(view.explicit).toBe(true);
    expect(view.configured?.fleet.memoryMaxBytes).toBe(2 * GIBIBYTE);
    expect(view.configured?.perFerret.memoryMaxBytes).toBe(GIBIBYTE / 2);
    expect(view.warnings.join(' ')).not.toContain('built-in defaults');

    const reads = read.mock.calls.length;
    await host.runJob('ferret-limits');
    expect(read.mock.calls.length).toBe(reads + 1);
    expect(tick).toHaveBeenCalledTimes(1);

    config = { enabled: false };
    await host.runJob('ferret-limits');
    expect(tick).toHaveBeenCalledTimes(1);
    const disabled = await host.request('GET', '/v1/cgroups/config');
    expect(LimitsViewSchema.parse(JSON.parse(disabled.body)).switchedOn).toBe(false);
    asFerret();
    const limitedCommands = execute.mock.calls.length;
    expect((await host.tool('terminal_open', { name: 'disabled' })).isError).not.toBe(true);
    // Limits off: no scope and no command to the user manager; the ferret keeps its place in the end order.
    expect(launched(tmux.calls).slice(0, 4)).toEqual(['choom', '-n', '800', '--']);
    expect(launched(tmux.calls)).toHaveLength(6);
    expect(execute.mock.calls.length).toBe(limitedCommands);
    await host.stop();
  });

  it('KCB-F a launch reads perFerret from limits.yaml through Ferrets', async () => {
    spyOn(EnforcementRuntime.prototype, 'current').mockResolvedValue({ kind: 'cgroups', ionice: false });
    const execute = spyOn(SpawnCgroupCommands.prototype, 'execute').mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: '',
    });
    // The Ferrets port answers limits.yaml; Terminals asks it at the launch, not at boot.
    const read = mock(async (): Promise<LimitsFile> => ({ perFerret: { memoryHigh: '128M', memoryMax: '256M' } }));
    const { host } = await subject(read);

    expect((await host.tool('terminal_open', { name: 'dev' })).isError).not.toBe(true);

    expect(read).toHaveBeenCalled();
    expect(execute.mock.calls.some(([args]) => args.includes(`MemoryHigh=${GIBIBYTE / 8}`))).toBe(true);
    expect(execute.mock.calls.some(([args]) => args.includes(`MemoryMax=${GIBIBYTE / 4}`))).toBe(true);
    await host.stop();
  });

  it('gives ferrets that ran before this daemon their place in the end order, once', async () => {
    const raise = spyOn(hostFs, 'raiseEndNumber').mockResolvedValue(undefined);
    const live = spyOn(RunnerCgroupPaneLedger.prototype, 'live')
      .mockResolvedValueOnce({ panes: [], unproven: [], incomplete: 'the list could not be read' })
      .mockResolvedValue({ panes: [{ sessionId: FERRET, pid: 4242 }], unproven: [] });
    const { host } = await subject();
    for (let look = 0; look < 4; look += 1) await host.runJob('ferret-end-order');

    expect(raise.mock.calls[0]).toEqual([4242, 800]);
    // One look that could not be made, one that was: then never again.
    expect(live).toHaveBeenCalledTimes(2);
    await host.stop();
  });

  it('moves the terminal server into a scope of its own on its tick, once, whatever the limits say', async () => {
    const daemon = '/user.slice/user-1000.slice/user@1000.service/app.slice/fyd.service';
    const placement = spyOn(ProcCgroupPlacements.prototype, 'placement').mockResolvedValue(`0::${daemon}\n`);
    const execute = spyOn(SpawnCgroupCommands.prototype, 'execute').mockResolvedValue({
      code: 0,
      stdout: 'o "/job/1"\n',
      stderr: '',
    });
    const { host, tmux } = await subject(
      undefined,
      'linux',
      args => (args[0] === 'display-message' && args[2] === '#{pid}' ? { stdout: '4242\n' } : {}),
      daemon,
    );

    await host.runJob('tmux-server-placement');
    await host.runJob('tmux-server-placement');

    expect(placement.mock.calls[0]?.[0]).toBe(4242);
    const asked = execute.mock.calls.map(([argv]) => argv).filter(argv => argv.includes('StartTransientUnit'));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('4242');
    expect(tmux.calls.some(call => call[0] === 'display-message' && call[2] === '#{pid}')).toBe(true);
    await host.stop();
  });

  it('moves the terminal server into its own scope BEFORE the command that makes the first pane runs', async () => {
    // Arrange: the server reads as the daemon's until the manager has run the move, then as the scope's (FT-15a).
    const daemon = '/user.slice/user-1000.slice/user@1000.service/app.slice/fyd.service';
    const moved = '/user.slice/user-1000.slice/user@1000.service/app.slice/x-tmux-1.scope';
    const events: string[] = [];
    let at = daemon;
    spyOn(ProcCgroupPlacements.prototype, 'placement').mockImplementation(async () => `0::${at}\n`);
    spyOn(SpawnCgroupCommands.prototype, 'execute').mockImplementation(async argv => {
      if (argv.includes('StartTransientUnit')) {
        events.push(`move ${argv.slice(0, 2).join(' ')}`);
        at = moved;
      }
      return { code: 0, stdout: 'o "/job/1"\n', stderr: '' };
    });
    const { host, tmux } = await subject(
      async () => ({ enabled: false }),
      'linux',
      args => {
        if (args[0] === 'display-message') return { stdout: '4242\n' };
        if (args[0] === 'new-session') events.push('new-session');
        return {};
      },
      daemon,
    );

    // Act
    const result = await host.tool('terminal_open', { name: 'dev' });

    // Assert
    expect(result.isError).not.toBe(true);
    expect(events).toEqual(['move busctl --address=unix:path=/run/user/1000/bus', 'new-session']);
    expect(tmux.calls.some(call => call[0] === 'new-session')).toBe(true);
    await host.stop();
  });

  it('asks nothing of a user manager where there is none to ask, and asks again after a refusal', async () => {
    const execute = spyOn(SpawnCgroupCommands.prototype, 'execute').mockResolvedValue({
      code: 1,
      stdout: '',
      stderr: 'refused',
    });
    spyOn(ProcCgroupPlacements.prototype, 'placement').mockResolvedValue('0::/fyd.service\n');
    const pid = (args: readonly string[]) => (args[2] === '#{pid}' ? { stdout: '4242\n' } : {});
    const mac = await subject(undefined, 'darwin', pid);
    const unplaced = await subject(undefined, 'linux', pid);
    const refused = await subject(undefined, 'linux', pid, '/fyd.service');

    await mac.host.runJob('tmux-server-placement');
    await unplaced.host.runJob('tmux-server-placement');
    expect(execute.mock.calls.some(([argv]) => argv.includes('StartTransientUnit'))).toBe(false);
    await refused.host.runJob('tmux-server-placement');
    await refused.host.runJob('tmux-server-placement');
    expect(execute.mock.calls.filter(([argv]) => argv.includes('StartTransientUnit'))).toHaveLength(2);
    await Promise.all([mac.host.stop(), unplaced.host.stop(), refused.host.stop()]);
  });

  it('passes the effective memory caps to the macOS memory watcher on each tick', async () => {
    const tick = spyOn(FleetMemoryWatcher.prototype, 'tickWatch').mockResolvedValue(undefined);
    const { host } = await subject(async () => ({ perFerret: { memoryHigh: '256M', memoryMax: '512M' } }), 'darwin');

    await host.runJob('ferret-limits');

    expect(tick).toHaveBeenCalledTimes(1);
    expect(tick.mock.calls[0]?.[0].perFerret.memoryHigh).toBe(GIBIBYTE / 4);
    expect(tick.mock.calls[0]?.[0].perFerret.memoryMax).toBe(GIBIBYTE / 2);
    await host.stop();
  });

  it('honors explicit enabled true by refusing an unconfined agent terminal', async () => {
    spyOn(EnforcementRuntime.prototype, 'current').mockResolvedValue({
      kind: 'direct',
      reason: 'fixture: no user manager',
      ionice: false,
    });
    const { host, tmux } = await subject(async () => ({ enabled: true }));

    await expect(host.tool('terminal_open', { name: 'dev' })).rejects.toThrow('cannot be applied');
    expect(tmux.calls.some(call => call[0] === 'new-session')).toBe(false);
    await host.stop();
  });

  it('honors enabled false in the planner and discloses defaults when the provider is absent', async () => {
    const disabled = await subject(async () => ({ enabled: false }));
    expect((await disabled.host.tool('terminal_open', { name: 'dev' })).isError).not.toBe(true);
    expect(launched(disabled.tmux.calls)).toHaveLength(2);
    await disabled.host.stop();

    const defaults = await subject();
    defaults.asOwner();
    const response = await defaults.host.request('GET', '/v1/cgroups/config');
    const view = LimitsViewSchema.parse(JSON.parse(response.body));
    expect(view.switchedOn).toBe(true);
    expect(view.explicit).toBe(false);
    expect(view.warnings).toContain('Ferrets does not provide effective limits; using built-in defaults.');
    await defaults.host.stop();
  });
});

describe('what the port hands out of the limits watcher', () => {
  it('should answer from the watcher on Linux, and say macOS does not have it', async () => {
    const kept = {
      at: '2026-12-22T18:00:00.000Z',
      rows: [{ ferret: FERRET, bytes: 5, capBytes: null, slowed: false }],
      fleetSlowed: false,
      stopped: [],
    };
    spyOn(FleetMemoryWatcher.prototype, 'memoryNow').mockReturnValue(kept);
    const linux = await subject();
    expect(await linux.host.provided(TerminalsPort).ferretMemory?.()).toEqual({ known: true, ...kept });
    await linux.host.stop();
    const mac = await subject(undefined, 'darwin');
    expect(await mac.host.provided(TerminalsPort).ferretMemory?.()).toEqual({ known: false, why: 'macos' });
    await mac.host.stop();
  });
});
