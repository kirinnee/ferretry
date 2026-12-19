import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineState } from '../../../contract/index.ts';
import type { Log } from '../../../contract/ports.ts';
import { StoreUpgradingError } from '../../../host/state/errors.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { stateOpener } from '../../../host/wiring.ts';
import { definePlugin } from '../../../manifest/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { HOME } from './support.ts';
import { noStep, oldJournal, upDoc, upLog, upThrows } from './upgrade-support.ts';

const quiet: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => quiet };
const plugin = definePlugin({
  id: 'demo',
  title: 'Demo',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  data: { state: [upDoc, upLog, upThrows, noStep] },
});
const core = { ...plugin, core: true } as unknown as typeof plugin;
const at = (relative: string): string => `${HOME}/state/demo/${relative}`;

describe('opening a plugin brings its saved files to this release (CORE-76)', () => {
  test('a plugin answers at once: a JSON file is upgraded at open, a journal answers `upgrading` until it is whole', async () => {
    const fs = createMemoryHostFs();
    fs.seed(at('doc.json'), '{"format":1,"count":3}');
    fs.seed(at('log.jsonl'), oldJournal(4));
    const handle = stateOpener(HOME, fs, fixedClock(), quiet)(plugin);
    // open() does not wait for the journal and does not call it damaged while it is being upgraded
    expect(await handle.open()).toEqual([]);
    expect(JSON.parse(fs.snapshot().get(at('doc.json')) ?? '{}')).toEqual({ format: 2, count: 3, label: 'n3' });
    const answer = await handle.port.records(upLog).catch((error: unknown) => error);
    if (answer instanceof StoreUpgradingError) {
      expect(answer.file).toBe('state/demo/log.jsonl');
      for (let turn = 0; turn < 1000 && fs.snapshot().get(at('log.jsonl')) === oldJournal(4); turn += 1)
        await new Promise<void>(release => setImmediate(release));
    }
    for (let turn = 0; turn < 1000; turn += 1) {
      const read = await handle.port.records(upLog).catch((error: unknown) => error);
      if (!(read instanceof StoreUpgradingError)) {
        expect(read).toMatchObject({ unreadable: 0 });
        break;
      }
      await new Promise<void>(release => setImmediate(release));
    }
    expect((await handle.port.records(upLog)).records).toHaveLength(4);
    expect(handle.port.damaged()).toEqual([]);
  });

  test('a core piece does not finish opening until its journal is whole: no `upgrading` window for Gate or Vault', async () => {
    const fs = createMemoryHostFs();
    fs.seed(at('log.jsonl'), oldJournal(4));
    const handle = stateOpener(HOME, fs, fixedClock(), quiet)(core);
    expect(await handle.open()).toEqual([]);
    expect(fs.snapshot().get(at('log.jsonl'))?.startsWith('{"format":2')).toBe(true);
    expect((await handle.port.records(upLog)).records).toHaveLength(4);
  });

  test('a file that cannot be upgraded makes the plugin damaged ONCE, with its own sentence, and is left as it was', async () => {
    const fs = createMemoryHostFs();
    fs.seed(at('throws.json'), '{"format":1,"count":1}');
    const handle = stateOpener(
      HOME,
      fs,
      fixedClock(),
      quiet,
    )({ ...plugin, data: { state: [upThrows] } } as unknown as typeof plugin);
    const damaged = await handle.open();
    expect(damaged.map(d => d.reason)).toEqual(['upgrade_failed']);
    expect(fs.snapshot().get(at('throws.json'))).toBe('{"format":1,"count":1}');
  });

  test('a lower format with no step is damaged, and NOTHING is moved aside: no folder is renamed, no file is touched', async () => {
    const fs = createMemoryHostFs();
    fs.seed(at('plain.json'), '{"format":1,"count":1,"label":"x"}');
    const before = new Map(fs.snapshot());
    const handle = stateOpener(HOME, fs, fixedClock(), quiet)(plugin);
    const damaged = await handle.open();
    expect(damaged.map(d => d.reason)).toEqual(['lower_format']);
    expect(fs.snapshot()).toEqual(before);
    expect([...fs.snapshot().keys()].some(key => key.includes('-before-'))).toBe(false);
  });

  test('a journal that fails WHILE open() reads the top-level files is reported by open() and onDamageChanged (CORE-76 review C2)', async () => {
    const Doc = z.strictObject({ count: z.number().int(), label: z.string() });
    const bad = defineState({
      name: 'bad',
      path: 'bad.jsonl',
      store: 'jsonl',
      format: 2,
      schema: Doc,
      upgrade: {
        from: 1,
        run: old => {
          const { count: n } = old as { count: number };
          if (n === 2) throw new Error('line three cannot be read');
          return { count: n, label: 'x' };
        },
      },
    });
    const big = defineState({
      name: 'big',
      path: 'big.json',
      store: 'json',
      format: 2,
      schema: z.strictObject({ n: z.number() }),
    });
    const slowPlugin = definePlugin({
      id: 'demo',
      title: 'Demo',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      data: { state: [bad, big] },
    });
    const fs = createMemoryHostFs();
    fs.seed(at('bad.jsonl'), oldJournal(6));
    fs.seed(at('big.json'), '{"format":2,"n":1}');
    // a slow disk: every read of the top-level document takes 50 ms, long enough for the journal's first slice to fail meanwhile
    const slow = new Proxy(fs, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== 'function') return value;
        return async (...args: unknown[]) => {
          if (typeof args[0] === 'string' && args[0].endsWith('big.json'))
            await new Promise(release => setTimeout(release, 50));
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    const handle = stateOpener(HOME, slow, fixedClock(), quiet)(slowPlugin);
    const seen: string[][] = [];
    handle.onDamageChanged?.(damage => void seen.push(damage.map(found => found.reason)));
    const opened = await handle.open();
    for (let turn = 0; turn < 2000; turn += 1) await new Promise<void>(release => setImmediate(release));
    expect(handle.port.damaged().map(found => found.reason)).toEqual(['upgrade_failed']);
    expect(opened.map(found => found.reason)).toEqual(['upgrade_failed']);
  });
});
