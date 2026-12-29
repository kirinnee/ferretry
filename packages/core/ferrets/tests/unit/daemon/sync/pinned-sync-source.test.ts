/**
 * Pins in Device Sync: `GET /v1/ferrets` stamps `pinnedAt` on each summary from the owner's pins, so the synced fleet rows
 * and `ferret:<id>` must carry it too (one view, `withPinned`'s own marker). The pins are read at start; a device that asks
 * sooner is never answered with an empty fleet or an absent ferret, and each ferret is told changed when they arrive.
 */
import { describe, expect, test } from 'bun:test';
import { ferretSyncSources } from '../../../../daemon/modules/sync-source.ts';
import type { FerretSummary } from '../../../../contract/index.ts';
import { ferretSummary } from '../../../../contract/testing/index.ts';

const PIN = '2026-12-01T09:00:00.000Z';

/** Every promise already resolved has told its readers. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
};

function rig(linkMark: (summary: FerretSummary) => FerretSummary = summary => summary) {
  const timers: (() => void)[] = [];
  const delays: number[] = [];
  const alpha = ferretSummary({ id: 'alpha' });
  const beta = ferretSummary({ id: 'beta' });
  const loads: { resolve: (pins: Map<string, string>) => void; reject: (error: Error) => void }[] = [];
  const warnings: string[] = [];
  const sources = ferretSyncSources({
    registry: { list: () => [alpha, beta], summary: ferret => [alpha, beta].find(each => each.id === ferret) },
    isArchived: () => false,
    clock: {
      // Every reading is a quarter second later than the one before: no fleet batch ever waits for its time.
      nowMs: (() => {
        let at = 0;
        return () => (at += 300);
      })(),
      after: (delay, run) => {
        delays.push(Number(delay));
        timers.push(run);
        return () => undefined;
      },
    },
    pinnedAt: () => new Promise((resolve, reject) => loads.push({ resolve, reject })),
    tags: async () => new Map([['beta', { tags: ['garden'] }]]),
    linkMark,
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
  return { sources, rows, status, loads, warnings, tick, delays };
}

describe('pins in the synced objects', () => {
  test('asked before the pins are read, every row is there (never an empty fleet or an absent ferret) and then gains its pin', async () => {
    const { rows, status, loads, tick } = rig();
    expect(Object.keys(rows()).sort()).toEqual(['alpha', 'beta']);
    expect(status('alpha')).toBeDefined();
    expect(rows().alpha).not.toHaveProperty('pinnedAt');
    // The read began at the first ask.
    expect(loads).toHaveLength(1);
    loads[0]?.resolve(new Map([['alpha', PIN]]));
    await settled();
    await tick();
    expect(rows().alpha?.pinnedAt).toBe(PIN);
    expect(rows().beta).not.toHaveProperty('pinnedAt');
  });

  test('the tags ride the same read: the row and ferret:<id> carry them', async () => {
    const { status, loads, rows, tick } = rig();
    rows();
    loads[0]?.resolve(new Map());
    await settled();
    await tick();
    expect(rows().beta).toMatchObject({ tags: ['garden'] });
    expect(status('beta')).toMatchObject({ tags: ['garden'] });
    expect(rows().alpha).not.toHaveProperty('tags');
  });

  test('ferret:<id> carries the pin as the fleet row does', async () => {
    const { status, loads, rows, tick } = rig();
    rows();
    loads[0]?.resolve(new Map([['alpha', PIN]]));
    await settled();
    await tick();
    expect(status('alpha')?.pinnedAt).toBe(PIN);
    expect(status('beta')).not.toHaveProperty('pinnedAt');
  });

  test('a pin change loads the new pins first and only then tells the objects (two quick ones end on the last)', async () => {
    const { sources, rows, loads, tick } = rig();
    rows();
    loads[0]?.resolve(new Map());
    await settled();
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
    await settled();
    loads[1]?.resolve(new Map([['alpha', PIN]]));
    await settled();
    await tick();
    expect(rows().beta?.pinnedAt).toBe(PIN);
    expect(rows().alpha?.pinnedAt).toBe(PIN);
  });

  test('a load that fails keeps the last good pins and says so once', async () => {
    const { sources, rows, loads, warnings, tick } = rig();
    rows();
    loads[0]?.resolve(new Map([['alpha', PIN]]));
    await settled();
    sources.pinChanged('beta');
    loads[1]?.reject(new Error('disk'));
    await settled();
    sources.pinChanged('beta');
    loads[2]?.reject(new Error('disk'));
    await settled();
    await tick();
    expect(rows().alpha?.pinnedAt).toBe(PIN);
    expect(warnings).toHaveLength(1);
  });

  test('the kernel is told to wait: ready holds until the pins are in, however long that takes', async () => {
    const { sources, loads } = rig();
    let ready = false;
    void sources.fleet.ready?.('fleet:rows').then(() => {
      ready = true;
    });
    void sources.ferret.ready?.('ferret:alpha');
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    // 5 s later, and 5 s after that: still nothing was said.
    expect(ready).toBe(false);
    expect(loads).toHaveLength(1);
    loads[0]?.resolve(new Map());
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(ready).toBe(true);
  });

  test('a first read that fails is tried again by itself with a growing wait, said once, and ready follows the first success', async () => {
    const { sources, loads, warnings, delays, tick } = rig();
    let ready = false;
    void sources.fleet.ready?.('fleet:rows').then(() => {
      ready = true;
    });
    loads[0]?.reject(new Error('disk'));
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    await tick();
    loads[1]?.reject(new Error('disk'));
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    await tick();
    expect(loads).toHaveLength(3);
    expect(delays.slice(0, 2)).toEqual([1000, 2000]);
    expect(warnings).toHaveLength(1);
    expect(ready).toBe(false);
    loads[2]?.resolve(new Map([['alpha', PIN]]));
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(ready).toBe(true);
  });
});

describe('the link chip in the synced objects', () => {
  const chip = { show: 'unreachable' as const, since: '2026-12-20T09:00:00.000Z', held: 2 };
  test('a ferret on a machine that cannot be reached carries its chip in its row and its status, and the others are as they were', async () => {
    const { rows, status, loads } = rig(summary =>
      summary.id === 'beta' ? ({ ...summary, link: chip } as FerretSummary) : summary,
    );
    loads[0]?.resolve(new Map());
    await Promise.resolve();
    expect((rows().beta as { link?: unknown }).link).toEqual(chip);
    expect((status('beta') as { link?: unknown }).link).toEqual(chip);
    expect(rows().alpha).not.toHaveProperty('link');
    expect(status('alpha')).not.toHaveProperty('link');
  });

  test('a link that moves with no registry change reaches a following device in one batch: the chip appears, and goes when the machine is back', async () => {
    let down = false;
    const { sources, rows, loads, tick } = rig(summary =>
      summary.id === 'beta' && down ? ({ ...summary, link: chip } as FerretSummary) : summary,
    );
    loads[0]?.resolve(new Map());
    await Promise.resolve();
    const told: unknown[] = [];
    const head = sources.fleet.head('fleet:rows');
    if (head === undefined) throw new Error('no head');
    sources.fleet.follow('fleet:rows', record => told.push(record));
    down = true;
    sources.changed('beta');
    sources.changed('beta');
    await tick();
    expect(told).toHaveLength(1);
    expect((rows().beta as { link?: unknown }).link).toEqual(chip);
    down = false;
    sources.changed('beta');
    await tick();
    expect(told).toHaveLength(2);
    expect(rows().beta).not.toHaveProperty('link');
  });
});
