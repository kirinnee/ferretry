import { describe, expect, test } from 'bun:test';
import type { Log } from '@ferretry/kernel/contract';
import { createMemoryHostFs } from '../../../../core/kernel/host/state/memory-fs.ts';
import { createStatePort } from '../../../../core/kernel/host/state/state-port.ts';
import { WATCH_STATE, type WatchSnapshot } from '../../contract/index.ts';
import { WatchStore } from '../../daemon/features/watch/store.ts';

/**
 * THE WATCH FILE OVER THE REAL STATE PORT (the kernel's own, over an in-memory disk): a computer that skipped releases holds a format
 * 1 file, the code reads format 3 and steps only from 2. That file must never take the plugin down (the PRs tab): it reads as "never
 * looked", the next look replaces it with a format 3 file, and a second start reads that.
 */
const HOME = '/invented-home';
const PROJECT = '11111111-1111-4111-8111-111111111111';
const PATH = `${HOME}/state/pulls/watch/${PROJECT}.json`;
const warnings: string[] = [];
const log: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: message => void warnings.push(message),
  error: () => undefined,
  child: () => log,
};
const OLD = JSON.stringify({ format: 1, repos: [] });
const SNAPSHOT: WatchSnapshot = {
  repos: [
    {
      repo: { provider: 'github', owner: 'octo', name: 'demo' },
      account: 'github-1',
      login: 'octo',
      pulls: [],
      checkedAt: '2026-12-27T08:00:00.000Z',
    },
  ],
};

const start = (disk = createMemoryHostFs()) => {
  const port = createStatePort({ home: HOME, pluginId: 'pulls', files: [WATCH_STATE], fs: disk });
  return { port, store: new WatchStore(port, log), disk };
};

describe('a watch file from a computer that skipped releases', () => {
  test('a format 1 file reads as never looked, the next look writes format 3, and a second start reads it', async () => {
    const first = start();
    first.disk.seed(PATH, OLD);
    expect(await first.store.read(PROJECT)).toBeUndefined();
    await first.store.write(PROJECT, SNAPSHOT);
    expect(JSON.parse((await first.disk.readText(PATH)) ?? '{}').format).toBe(3);
    // Nothing is down: the plugin has no damaged file left to report.
    expect(first.port.damaged()).toEqual([]);
    const second = start(first.disk);
    expect((await second.store.read(PROJECT))?.repos[0]?.repo.name).toBe('demo');
  });

  test('a refusal that is not "too old" stands: a disk error is passed on and a file of a newer Ferretry is never written over', async () => {
    const broken = createMemoryHostFs();
    broken.seed(PATH, OLD);
    const fails = start({
      ...broken,
      writeAtomic: async () => {
        throw new Error('invented disk fault');
      },
    });
    await expect(fails.store.write(PROJECT, SNAPSHOT)).rejects.toThrow();
    expect(await broken.readText(PATH)).toBe(OLD);

    const newer = start();
    const text = JSON.stringify({ format: 4, repos: [] });
    newer.disk.seed(PATH, text);
    await expect(newer.store.write(PROJECT, SNAPSHOT)).rejects.toThrow();
    expect(await newer.disk.readText(PATH)).toBe(text);
  });
});
