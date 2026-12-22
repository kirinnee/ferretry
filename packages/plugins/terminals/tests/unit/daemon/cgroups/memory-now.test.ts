import { describe, it } from 'bun:test';
import should from 'should';
import { GIBIBYTE } from '../../../../daemon/lib/protocol/limits.ts';
import { FleetMemoryWatcher, type FleetSighting } from '../../../../daemon/lib/cgroups/index.ts';

const SESSION = 'aaaaaaaa-1111-2222-3333-444444444444';
const SCOPE = `ferretry-agent-${SESSION}-a1b2c3d4.scope`;
const events = (high: number, oomKill = 0) => ({ high, max: 0, oom: oomKill, oomKill });

function harness() {
  let sighting: FleetSighting | undefined;
  const watcher = new FleetMemoryWatcher({
    fleet: { read: async () => sighting, largest: async () => [{ argv: 'bun test --coverage', rssBytes: 7 }] },
    memory: { sessions: async () => [], total: async () => 0 },
    notes: { note: async () => undefined, callsign: async () => 'gertrude' },
    now: () => 1_000_000,
    iso: ms => new Date(ms).toISOString(),
  });
  return { watcher, see: (next: FleetSighting) => (sighting = next) };
}

describe('what the watcher hands out of its last look', () => {
  it('should say nothing before the first look', () => {
    should(harness().watcher.memoryNow()).be.undefined();
  });

  it('should hand out the memory and the cap it kept, and read nothing', async () => {
    // Arrange
    const { watcher, see } = harness();
    see({
      events: events(0),
      scopes: [
        {
          scope: SCOPE,
          events: events(0),
          currentBytes: 3 * GIBIBYTE,
          applied: { memoryHigh: 12 * GIBIBYTE },
        },
      ],
    });

    // Act
    await watcher.tickLinux();

    // Assert
    should(watcher.memoryNow()).deepEqual({
      at: new Date(1_000_000).toISOString(),
      fleetSlowed: false,
      rows: [{ ferret: SESSION, bytes: 3 * GIBIBYTE, capBytes: 12 * GIBIBYTE, slowed: false }],
      stopped: [],
    });
  });

  it('should give an unreadable memory as null, never 0', async () => {
    // Arrange
    const { watcher, see } = harness();
    see({ events: events(0), scopes: [{ scope: SCOPE, events: events(0) }] });

    // Act
    await watcher.tickLinux();

    // Assert
    should(watcher.memoryNow()?.rows).deepEqual([{ ferret: SESSION, bytes: null, slowed: false }]);
  });

  it('should name who was stopped for memory and never what was running', async () => {
    // Arrange
    const { watcher, see } = harness();
    see({ events: events(0), scopes: [{ scope: SCOPE, events: events(0), currentBytes: 1 }] });
    await watcher.tickLinux();
    see({ events: events(0, 1), scopes: [{ scope: SCOPE, events: events(0, 1), currentBytes: 1 }] });

    // Act
    await watcher.tickLinux();

    // Assert
    const stopped = watcher.memoryNow()?.stopped;
    should(stopped).deepEqual([{ ferret: SESSION, at: new Date(1_000_000).toISOString() }]);
    should(JSON.stringify(watcher.memoryNow())).not.containEql('bun');
  });

  it('should say no limit only when the kernel reports none, and leave the cap out when it was not read', async () => {
    const { watcher, see } = harness();
    const looked = async (applied: Record<string, unknown> | undefined) => {
      see({
        events: events(0),
        scopes: [{ scope: SCOPE, events: events(0), currentBytes: 1, ...(applied ? { applied } : {}) }],
      });
      await watcher.tickLinux();
      return watcher.memoryNow()?.rows[0];
    };
    should(await looked({ memoryHigh: null, memoryMax: null })).containEql({ capBytes: null });
    should(await looked({ memoryHigh: null, memoryMax: 5 })).containEql({ capBytes: 5 });
    should(await looked({ memoryHigh: null })).not.have.property('capBytes');
    should(await looked(undefined)).not.have.property('capBytes');
  });

  it('should say the ferrets together are slowed when only the fleet slice went over its soft limit', async () => {
    const { watcher, see } = harness();
    see({ events: events(0), localEvents: events(0), scopes: [{ scope: SCOPE, events: events(0), currentBytes: 1 }] });
    await watcher.tickLinux();
    should(watcher.memoryNow()?.fleetSlowed).be.false();
    see({ events: events(2), localEvents: events(2), scopes: [{ scope: SCOPE, events: events(0), currentBytes: 1 }] });
    await watcher.tickLinux();
    should(watcher.memoryNow()).containEql({ fleetSlowed: true });
    should(watcher.memoryNow()?.rows[0]?.slowed).be.false();
  });
});
