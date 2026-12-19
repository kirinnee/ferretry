import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineState } from '../../../contract/index.ts';
import type { Log } from '../../../contract/ports.ts';
import { StateCheck } from '../../../host/state-check.ts';
import { StoreUpgradingError } from '../../../host/state/errors.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { stateOpener } from '../../../host/wiring.ts';
import { definePlugin } from '../../../manifest/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { HOME } from './support.ts';
import { oldJournal, settle, upCard, upJournal, upLog, upgradeWorld } from './upgrade-support.ts';

const count = (text: string): number => text.split('\n').filter(line => line !== '').length;
const quiet: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => quiet };

describe('one upgrade per file, however many calls arrive at once (CORE-76 review B1)', () => {
  test('N concurrent first calls start ONE stream and leave ONE file with the same line count', async () => {
    const world = upgradeWorld();
    const lines = 3000;
    world.fs.seed(world.path('log.jsonl'), oldJournal(lines));
    const answers = await Promise.allSettled([
      world.port.records(upLog),
      world.port.records(upLog),
      world.port.tail(upLog, { maxBytes: 1024 }),
    ]);
    for (const answer of answers) {
      expect(answer.status).toBe('rejected');
      expect((answer as PromiseRejectedResult).reason).toBeInstanceOf(StoreUpgradingError);
    }
    await settle(world);
    expect(count(world.fs.snapshot().get(world.path('log.jsonl')) ?? '')).toBe(lines);
    expect(world.port.damaged()).toEqual([]);
    expect((await world.port.records(upLog)).records).toHaveLength(lines);
  });

  test('concurrent first calls on a file that is already current all read it (no false refusal)', async () => {
    const world = upgradeWorld();
    world.fs.seed(
      world.path('log.jsonl'),
      `${JSON.stringify({ format: 2, count: 1, label: 'n1' })}\n${JSON.stringify({ format: 2, count: 2, label: 'n2' })}\n`,
    );
    const answers = await Promise.all([world.port.records(upLog), world.port.records(upLog)]);
    expect(answers.map(answer => answer.records.length)).toEqual([2, 2]);
  });
});

describe('the sweep never calls an upgradable journal damaged, and upgrades every one (CORE-76 review B2, C1)', () => {
  test('two N-1 journal members, one page: nothing is damaged, and the second is deferred, not skipped', async () => {
    const world = upgradeWorld();
    world.fs.seed(world.path('journals/a.jsonl'), oldJournal(2000));
    world.fs.seed(world.path('journals/b.jsonl'), oldJournal(5));
    const page = await world.port.checkPage(undefined, 64);
    expect(world.port.damaged()).toEqual([]);
    // b waits for a: the page says so, so a walk does not read "same cursor" as "nothing more to do"
    expect(page.waiting).toBe(true);
    expect(page.next).toBeDefined();
    await settle(world);
    expect(world.port.damaged()).toEqual([]);
    await world.port.checkPage(page.next, 64);
    await settle(world);
    for (const name of ['a', 'b'])
      expect(
        world.fs
          .snapshot()
          .get(world.path(`journals/${name}.jsonl`))
          ?.startsWith('{"format":2'),
      ).toBe(true);
    expect(world.port.damaged()).toEqual([]);
    expect((await world.port.records(upJournal, 'b')).records).toHaveLength(5);
  });

  test('the REAL StateCheck over three N-1 journal members steps until false: all three end at format 2', async () => {
    const world = upgradeWorld();
    world.fs.seed(world.path('journals/a.jsonl'), oldJournal(50_000));
    world.fs.seed(world.path('journals/b.jsonl'), oldJournal(5));
    world.fs.seed(world.path('journals/c.jsonl'), oldJournal(5));
    const check = new StateCheck(
      [{ plugin: 'demo', checkPage: (cursor, limit) => world.port.checkPage(cursor, limit) }],
      quiet,
    );
    let steps = 0;
    while ((await check.step()) && steps < 100_000) {
      steps += 1;
      await new Promise<void>(release => setImmediate(release));
    }
    expect(steps).toBeLessThan(100_000);
    await settle(world);
    for (const name of ['a', 'b', 'c'])
      expect(
        world.fs
          .snapshot()
          .get(world.path(`journals/${name}.jsonl`))
          ?.startsWith('{"format":2'),
      ).toBe(true);
    expect(world.port.damaged()).toEqual([]);
  });
});

describe('a write to a member nobody has read yet: the upgrade gate runs before the unverified-member check (CORE-70 + CORE-76)', () => {
  test('a JSON member at the previous format is upgraded then written: no lower_format damage', async () => {
    const world = upgradeWorld();
    world.fs.seed(world.path('cards/x.json'), '{"format":1,"count":3}');
    await world.port.write(upCard, { count: 4, label: 'four' }, 'x');
    expect(world.port.damaged()).toEqual([]);
    expect(JSON.parse(world.fs.snapshot().get(world.path('cards/x.json')) ?? '{}')).toMatchObject({
      format: 2,
      count: 4,
    });
  });

  test('an append to a journal member at the previous format answers upgrading, then lands once it is whole: no lower_format damage', async () => {
    const world = upgradeWorld();
    world.fs.seed(world.path('journals/b.jsonl'), oldJournal(5));
    const first = await world.port.append(upJournal, { count: 9, label: 'n9' }, 'b').catch((error: unknown) => error);
    expect(first).toBeInstanceOf(StoreUpgradingError);
    expect(world.port.damaged()).toEqual([]);
    await settle(world);
    await world.port.append(upJournal, { count: 9, label: 'n9' }, 'b');
    expect(world.port.damaged()).toEqual([]);
    expect((await world.port.records(upJournal, 'b')).records).toHaveLength(6);
  });
});

describe('a background journal upgrade that fails is reported by the port that is served (CORE-76 review B3)', () => {
  const Doc = z.strictObject({ count: z.number().int(), label: z.string() });
  const thrower = defineState({
    name: 'log',
    path: 'log.jsonl',
    store: 'jsonl',
    format: 2,
    schema: Doc,
    upgrade: {
      from: 1,
      run: old => {
        const { count: n } = old as { count: number };
        if (n === 2) throw new Error('line three cannot be read');
        return { count: n, label: `n${n}` };
      },
    },
  });
  const plugin = definePlugin({
    id: 'demo',
    title: 'Demo',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    data: { state: [thrower] },
  });

  test('the damage reaches onDamageChanged and the served port, and the plugin is not left `serving`', async () => {
    const fs = createMemoryHostFs();
    fs.seed(`${HOME}/state/demo/log.jsonl`, oldJournal(6));
    const handle = stateOpener(HOME, fs, fixedClock(), quiet)(plugin);
    const seen: string[][] = [];
    handle.onDamageChanged?.(damage => void seen.push(damage.map(found => found.reason)));
    expect(await handle.open()).toEqual([]);
    for (let turn = 0; turn < 2000 && handle.port.damaged().length === 0; turn += 1)
      await new Promise<void>(release => setImmediate(release));
    expect(handle.port.damaged().map(found => found.reason)).toEqual(['upgrade_failed']);
    expect(seen).toContainEqual(['upgrade_failed']);
    expect(fs.snapshot().get(`${HOME}/state/demo/log.jsonl`)).toBe(oldJournal(6));
  });
});
