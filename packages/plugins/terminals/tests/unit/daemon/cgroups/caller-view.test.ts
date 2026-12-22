import { describe, it } from 'bun:test';
import should from 'should';
import { GIBIBYTE } from '../../../../daemon/lib/protocol/limits.ts';
import {
  type CgroupHostFacts,
  EnforcementRuntime,
  FleetMemoryWatcher,
  LimitsService,
  type FleetSighting,
} from '../../../../daemon/lib/cgroups/index.ts';
import { limitsReach } from '../../../../daemon/lib/runtime/mounts/cgroups.ts';

/** What one ferret may be told about the limits: its own lineage's rows, never another ferret's. */

const MINE = 'aaaaaaaa-1111-2222-3333-444444444444';
const OTHER = 'bbbbbbbb-1111-2222-3333-444444444444';
const SECRET = 'hunter2-api-token';
const events = (high: number, oomKill = 0) => ({ high, max: 0, oom: oomKill, oomKill });
const scopeOf = (id: string, high: number, oomKill = 0) => ({
  scope: `ferretry-agent-${id}-a1b2c3d4.scope`,
  events: events(high, oomKill),
  currentBytes: 11 * GIBIBYTE,
  highBytes: 12 * GIBIBYTE,
});
const HOST: CgroupHostFacts = {
  platform: 'linux',
  unifiedHierarchy: true,
  cpus: 8,
  physicalBytes: 61 * GIBIBYTE,
  memoryCeilingBytes: 48 * GIBIBYTE,
  ceilingSource: 'test',
  swapBytes: 0,
};

/** Both ferrets are slowed and killed once, the other one running `deploy --token <secret>`. */
async function service(launchFailed = false): Promise<LimitsService> {
  let sighting: FleetSighting = { events: events(0), scopes: [scopeOf(MINE, 0), scopeOf(OTHER, 0)] };
  const names: Record<string, string> = { [MINE]: 'mine-callsign', [OTHER]: 'other-callsign' };
  const watcher = new FleetMemoryWatcher({
    fleet: { read: async () => sighting, largest: async () => [{ argv: `deploy --token ${SECRET}`, rssBytes: 9 }] },
    memory: { sessions: async () => [], total: async () => 0 },
    notes: { note: async () => undefined, callsign: async id => names[id] },
    now: () => 1_000_000,
    iso: ms => new Date(ms).toISOString(),
  });
  await watcher.tickLinux();
  sighting = { events: events(2, 2), scopes: [scopeOf(MINE, 1, 1), scopeOf(OTHER, 1, 1)] };
  await watcher.tickLinux();
  const enforcement = new EnforcementRuntime(
    async () => ({ kind: 'cgroups', ionice: true }),
    () => 0,
  );
  await enforcement.current();
  if (launchFailed) enforcement.recordLaunchFailure(`could not configure ferretry_fleet-${OTHER}.slice`, OTHER);
  return new LimitsService({
    limits: async () => ({}),
    host: HOST,
    enforcement,
    disk: { read: async () => ({ scheduler: 'none' }) },
    services: { read: async () => ({ voiceState: 'running' }) },
    watcher,
    placements: { placement: async () => '0::/user.slice/app.slice/fyd.service' },
    daemonPid: 1,
    file: 'limits.yaml',
    uid: 1000,
    clock: iso => iso.slice(11, 16),
  });
}

describe('the limits view for one caller', () => {
  it('should show a person every ferret, as before', async () => {
    // Arrange / Act
    const view = await (await service()).view();

    // Assert
    should(view.throttled.map(entry => entry.sessionId).sort()).deepEqual([MINE, OTHER]);
    should(view.killed).have.length(2);
    should(view.lines.join('\n')).containEql('2 ferrets slowed');
  });

  it('should tell a ferret nothing about another ferret, in rows, sentences or counts', async () => {
    // Arrange
    const reach = limitsReach({ credential: { tokenClass: 'ferret', ferret: MINE } } as never, {
      mayTouch: (from, ferret) => from === ferret,
    });

    // Act
    const view = await (await service(true)).view(reach);

    // Assert
    should(view.throttled.map(entry => entry.sessionId)).deepEqual([MINE]);
    should(view.killed.map(entry => entry.sessionId)).deepEqual([MINE]);
    should(view.lines.join('\n')).containEql('1 ferret slowed');
    const text = JSON.stringify(view);
    for (const hidden of [OTHER, 'other-callsign', 'ferretry_fleet-']) should(text).not.containEql(hidden);
    should(view.notEnforcedBecause).be.undefined();
  });

  it('should show a ferret no rows when it is unknown or the lineage check fails', async () => {
    // Arrange
    const unknown = limitsReach({ credential: { tokenClass: 'admin' }, actor: 'ferret:' } as never, {
      mayTouch: () => true,
    });
    const failing = limitsReach({ credential: { tokenClass: 'ferret', ferret: MINE } } as never, {
      mayTouch: () => {
        throw new Error('lineage unreadable');
      },
    });

    // Act / Assert
    for (const reach of [unknown, failing]) {
      const view = await (await service()).view(reach);
      should([view.throttled, view.killed, view.overBudget]).deepEqual([[], [], []]);
      should(JSON.stringify(view)).not.containEql(MINE);
    }
  });

  it('should keep a secret typed as an argument out of everything a killed ferret says', async () => {
    // Arrange / Act
    const view = await (await service()).view();

    // Assert — the program's name stays; its arguments never do.
    should(JSON.stringify(view)).not.containEql(SECRET);
    should(view.killed[0]?.what).equal('deploy');
  });
});
