/**
 * Pins in Device Sync: `GET /v1/ferrets` stamps `pinnedAt` on each summary from the owner's pins, so the synced fleet rows
 * and `ferret:<id>` must carry it too (one view, `withPinned`'s own marker), and a device must never be told "not pinned"
 * for a ferret that is, because the pins had not been read yet.
 */
import { describe, expect, test } from 'bun:test';
import { ferretSyncSources } from '../../../../daemon/modules/sync-source.ts';
import { ferretSummary } from '../../../../contract/testing/index.ts';

const PIN = '2026-12-01T09:00:00.000Z';

function rig() {
  const timers: (() => void)[] = [];
  const alpha = ferretSummary({ id: 'alpha' });
  const beta = ferretSummary({ id: 'beta' });
  const loads: { resolve: (pins: Map<string, string>) => void; reject: (error: Error) => void }[] = [];
  const warnings: string[] = [];
  const sources = ferretSyncSources({
    registry: { list: () => [alpha, beta], summary: ferret => [alpha, beta].find(each => each.id === ferret) },
    isArchived: () => false,
    clock: {
      nowMs: () => 7,
      after: (_delay, run) => {
        timers.push(run);
        return () => undefined;
      },
    },
    pinnedAt: () => new Promise((resolve, reject) => loads.push({ resolve, reject })),
    warn: message => warnings.push(message),
  });
  const rows = (): Record<string, { pinnedAt?: string }> =>
    (sources.fleet.snapshot('fleet:rows', 100_000)?.page ?? {}) as Record<string, { pinnedAt?: string }>;
  const status = (id: string) =>
    sources.ferret.snapshot(`ferret:${id}`, 100_000)?.page as { pinnedAt?: string } | undefined;
  const tick = async (): Promise<void> => {
    for (const run of timers.splice(0)) run();
    await Promise.resolve();
  };
  return { sources, rows, status, loads, warnings, tick };
}

describe('pins in the synced objects', () => {
  test('nothing is answered before the pins are read: no row ever says "not pinned" by mistake', async () => {
    const { rows, status, loads, tick } = rig();
    expect(rows()).toEqual({});
    expect(status('alpha')).toBeUndefined();
    expect(loads).toHaveLength(1);
    loads[0]?.resolve(new Map([['alpha', PIN]]));
    await Promise.resolve();
    await Promise.resolve();
    await tick();
    expect(rows().alpha?.pinnedAt).toBe(PIN);
    expect(rows().beta).not.toHaveProperty('pinnedAt');
  });

  test('ferret:<id> carries the pin as the fleet row does', async () => {
    const { status, loads, rows, tick } = rig();
    rows();
    loads[0]?.resolve(new Map([['alpha', PIN]]));
    await Promise.resolve();
    await Promise.resolve();
    await tick();
    expect(status('alpha')?.pinnedAt).toBe(PIN);
    expect(status('beta')).not.toHaveProperty('pinnedAt');
  });

  test('a pin change loads the new pins first and only then tells the objects (two quick ones end on the last)', async () => {
    const { sources, rows, loads, tick } = rig();
    rows();
    loads[0]?.resolve(new Map());
    await Promise.resolve();
    await Promise.resolve();
    await tick();
    sources.pinChanged('alpha');
    sources.pinChanged('beta');
    expect(loads).toHaveLength(3);
    // the older load answers LAST: it must not win
    loads[2]?.resolve(
      new Map([
        ['alpha', PIN],
        ['beta', PIN],
      ]),
    );
    await Promise.resolve();
    await Promise.resolve();
    loads[1]?.resolve(new Map([['alpha', PIN]]));
    await Promise.resolve();
    await Promise.resolve();
    await tick();
    expect(rows().beta?.pinnedAt).toBe(PIN);
    expect(rows().alpha?.pinnedAt).toBe(PIN);
  });

  test('a load that fails keeps the last good pins and says so once', async () => {
    const { sources, rows, loads, warnings, tick } = rig();
    rows();
    loads[0]?.resolve(new Map([['alpha', PIN]]));
    await Promise.resolve();
    await Promise.resolve();
    sources.pinChanged('beta');
    loads[1]?.reject(new Error('disk'));
    await Promise.resolve();
    await Promise.resolve();
    sources.pinChanged('beta');
    loads[2]?.reject(new Error('disk'));
    await Promise.resolve();
    await Promise.resolve();
    await tick();
    expect(rows().alpha?.pinnedAt).toBe(PIN);
    expect(warnings).toHaveLength(1);
  });
});
