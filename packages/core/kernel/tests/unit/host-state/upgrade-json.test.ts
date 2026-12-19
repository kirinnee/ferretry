import { describe, expect, test } from 'bun:test';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { StoreDamagedError } from '../../../host/state/errors.ts';
import { noStep, settle, upCard, upBroken, upDoc, upThrows, upgradeWorld } from './upgrade-support.ts';

describe('a JSON document at the previous format is upgraded once, then read as the new one (CORE-76)', () => {
  test('the first read upgrades it inline: the value is the new shape and the file on disk is format 2', async () => {
    const { port, fs, path } = upgradeWorld();
    fs.seed(path('doc.json'), '{"format":1,"count":4}');
    expect(await port.read(upDoc)).toEqual({ ok: true, value: { count: 4, label: 'n4' } });
    const stored = JSON.parse(fs.snapshot().get(path('doc.json')) ?? '{}') as Record<string, unknown>;
    expect(stored).toEqual({ format: 2, count: 4, label: 'n4' });
    expect(Object.keys(stored)[0]).toBe('format');
    // no temp file is left beside it
    expect([...fs.snapshot().keys()].filter(key => key.includes('doc.json'))).toEqual([path('doc.json')]);
    expect(port.damaged()).toEqual([]);
  });

  test('the step runs once: a second read of an upgraded file never calls it again', async () => {
    let calls = 0;
    const counted = {
      ...upDoc,
      upgrade: {
        from: 1,
        run: (old: unknown) => {
          calls += 1;
          return { ...(old as object), label: 'x' };
        },
      },
    };
    const { port, fs, path } = upgradeWorld();
    fs.seed(path('doc.json'), '{"format":1,"count":1}');
    const { createStatePort } = await import('../../../host/state/state-port.ts');
    const own = createStatePort({ home: '/home/fy', pluginId: 'demo', files: [counted], fs });
    await own.read(counted);
    await own.read(counted);
    await own.update(counted, current => ({ count: (current?.count ?? 0) + 1, label: 'y' }));
    expect(calls).toBe(1);
    expect(port.damaged()).toEqual([]);
  });

  test('update and write start from the upgraded document, never from the old bytes', async () => {
    const { port, fs, path } = upgradeWorld();
    fs.seed(path('doc.json'), '{"format":1,"count":4}');
    const updated = await port.update(upDoc, current => ({ count: (current?.count ?? 0) + 1, label: 'five' }));
    expect(updated).toEqual({ ok: true, value: { count: 5, label: 'five' } });
    fs.seed(path('cards/a.json'), '{"format":1,"count":9}');
    await port.write(upCard, { count: 10, label: 'ten' }, 'a');
    expect(await port.read(upCard, 'a')).toEqual({ ok: true, value: { count: 10, label: 'ten' } });
  });

  test('a collection member is upgraded on its first read, and only that member', async () => {
    const { port, fs, path } = upgradeWorld();
    fs.seed(path('cards/a.json'), '{"format":1,"count":1}');
    fs.seed(path('cards/b.json'), '{"format":1,"count":2}');
    expect(await port.read(upCard, 'a')).toEqual({ ok: true, value: { count: 1, label: 'n1' } });
    expect(fs.snapshot().get(path('cards/b.json'))).toBe('{"format":1,"count":2}');
  });

  test('the background check upgrades the members nobody read, so none is left at the old format', async () => {
    const world = upgradeWorld();
    for (const name of ['a', 'b', 'c'])
      world.fs.seed(world.path(`cards/${name}.json`), `{"format":1,"count":${name.length}}`);
    let page = await world.port.checkPage(undefined, 64);
    while (page.next !== undefined) page = await world.port.checkPage(page.next, 64);
    for (const name of ['a', 'b', 'c'])
      expect(JSON.parse(world.fs.snapshot().get(world.path(`cards/${name}.json`)) ?? '{}')).toEqual({
        format: 2,
        count: 1,
        label: 'n1',
      });
    expect(world.port.damaged()).toEqual([]);
  });

  test('a file two formats behind is too_old: named, untouched, never wiped', async () => {
    const { port, fs, path } = upgradeWorld();
    fs.seed(path('doc.json'), '{"format":0,"count":1}');
    const read = await port.read(upDoc);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.error.reason).toBe('too_old');
    expect(read.error.sentence).toContain('state/demo/doc.json');
    expect(read.error.sentence).toContain('Nothing was changed or deleted');
    expect(fs.snapshot().get(path('doc.json'))).toBe('{"format":0,"count":1}');
    expect(port.damaged().map(d => d.reason)).toEqual(['too_old']);
  });

  test('a previous format with no step stays lower_format; a newer one stays higher_format', async () => {
    const { port, fs, path } = upgradeWorld();
    fs.seed(path('plain.json'), '{"format":1,"count":1,"label":"x"}');
    const lower = await port.read(noStep);
    expect(lower.ok === false && lower.error.reason).toBe('lower_format');
    fs.seed(path('doc.json'), '{"format":3,"count":1}');
    const higher = await port.read(upDoc);
    expect(higher.ok === false && higher.error.reason).toBe('higher_format');
    expect(fs.snapshot().get(path('doc.json'))).toBe('{"format":3,"count":1}');
  });

  test('a step that throws is upgrade_failed: the file is exactly as it was', async () => {
    const { port, fs, path } = upgradeWorld();
    fs.seed(path('throws.json'), '{"format":1,"count":1}');
    const read = await port.read(upThrows);
    expect(read.ok === false && read.error.reason).toBe('upgrade_failed');
    expect(read.ok === false && read.error.sentence).toContain('cannot read the old shape');
    expect(fs.snapshot().get(path('throws.json'))).toBe('{"format":1,"count":1}');
    expect(port.damaged().map(d => d.file)).toEqual(['state/demo/throws.json']);
  });

  test('a step whose answer fails the new schema is upgrade_failed, and nothing is written', async () => {
    const { port, fs, path } = upgradeWorld();
    fs.seed(path('broken.json'), '{"format":1,"count":1}');
    const read = await port.read(upBroken);
    expect(read.ok === false && read.error.reason).toBe('upgrade_failed');
    expect(read.ok === false && read.error.sentence).toContain('does not fit the new format');
    expect(fs.snapshot().get(path('broken.json'))).toBe('{"format":1,"count":1}');
    await expect(port.write(upBroken, { count: 1, label: 'x' })).rejects.toBeInstanceOf(StoreDamagedError);
  });

  test('a failed upgrade is not tried again until the file changes; a restored file reads at once', async () => {
    let calls = 0;
    const world = upgradeWorld();
    const counted = {
      ...upThrows,
      upgrade: {
        from: 1,
        run: () => {
          calls += 1;
          throw new Error('no');
        },
      },
    };
    const { createStatePort } = await import('../../../host/state/state-port.ts');
    const port = createStatePort({ home: '/home/fy', pluginId: 'demo', files: [counted], fs: world.fs });
    world.fs.seed(world.path('throws.json'), '{"format":1,"count":1}');
    await port.read(counted);
    await port.read(counted);
    expect(calls).toBe(1);
    world.fs.seed(world.path('throws.json'), '{"format":2,"count":1,"label":"ok"}');
    expect(await port.read(counted)).toEqual({ ok: true, value: { count: 1, label: 'ok' } });
    expect(port.damaged()).toEqual([]);
  });

  test('a crash between the temp file and the rename leaves the source whole; the next open upgrades it from the start', async () => {
    const fs = createMemoryHostFs();
    const first = upgradeWorld({ fs });
    fs.seed(first.path('doc.json'), '{"format":1,"count":6}');
    fs.failNextWrite();
    const crashed = await first.port.read(upDoc);
    expect(crashed.ok === false && crashed.error.reason).toBe('upgrade_failed');
    // the source is byte for byte what it was: the rename is the commit, and it never happened
    expect(fs.snapshot().get(first.path('doc.json'))).toBe('{"format":1,"count":6}');
    const second = upgradeWorld({ fs });
    expect(await second.port.read(upDoc)).toEqual({ ok: true, value: { count: 6, label: 'n6' } });
    expect(JSON.parse(fs.snapshot().get(second.path('doc.json')) ?? '{}')).toEqual({
      format: 2,
      count: 6,
      label: 'n6',
    });
  });

  test('a reader never sees empty, damaged or two shapes: many readers racing the upgrade all get the new shape', async () => {
    const { port, fs, path } = upgradeWorld();
    fs.seed(path('doc.json'), '{"format":1,"count":2}');
    const reads = await Promise.all(Array.from({ length: 20 }, () => port.read(upDoc)));
    for (const read of reads) expect(read).toEqual({ ok: true, value: { count: 2, label: 'n2' } });
  });

  test('upgradeAtOpen upgrades every single file and names the ones that could not be', async () => {
    const world = upgradeWorld();
    world.fs.seed(world.path('doc.json'), '{"format":1,"count":1}');
    world.fs.seed(world.path('throws.json'), '{"format":1,"count":1}');
    const failed = await world.port.upgradeAtOpen({ wait: true });
    expect(failed.map(found => found.damage.reason)).toEqual(['upgrade_failed']);
    expect(failed[0]?.def.name).toBe('throws');
    await settle(world);
    expect(JSON.parse(world.fs.snapshot().get(world.path('doc.json')) ?? '{}').format).toBe(2);
  });
});
