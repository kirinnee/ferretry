import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { instantFromEpochMs } from '@ferretry/std';
import { defineState } from '../../../contract/index.ts';
import { StoreDamagedError } from '../../../host/state/errors.ts';
import { openPluginState } from '../../../host/state/open-plugin-state.ts';
import { createStatePort, type StateCheckCursor } from '../../../host/state/state-port.ts';
import { StateCheck } from '../../../host/state-check.ts';
import { blobFile, counterFile, HOME, memoryStore, requiredFile, taskFile } from './support.ts';

/** CORE-70: boot looks at the single files; a collection's members are checked at first read and by a paced job. */
const Row = z.strictObject({ count: z.number().int() });
const journal = defineState({ name: 'journal', path: 'journals/*.jsonl', store: 'jsonl', format: 1, schema: Row });
const softJournal = defineState({
  name: 'soft',
  path: 'soft/*.jsonl',
  store: 'jsonl',
  format: 1,
  schema: Row,
  onDamaged: { narrower: 'reads as empty' },
});
const files = [requiredFile, counterFile, taskFile, journal, softJournal, blobFile] as const;
const clock = { now: () => instantFromEpochMs(Date.UTC(2026, 11, 9, 9, 5)) };
const GOOD = '{"format":1,"count":1}\n';
const BAD_LINE = '{"format":1,"count":1}\nnot json\n{"format":1,"count":2}\n';

function store(over: Partial<Parameters<typeof createStatePort>[0]> = {}) {
  const base = memoryStore({ files, ...over });
  base.fs.seed(base.path('required.json'), '{"format":1,"count":1}');
  return base;
}
const open = (fs: ReturnType<typeof memoryStore>['fs'], members?: 'all' | 'top-level') =>
  openPluginState({
    home: HOME,
    pluginId: 'demo',
    files,
    fs,
    clock,
    kind: 'core',
    liveTargets: false,
    ...(members === undefined ? {} : { members }),
  });

describe('openPluginState at boot: top-level files only', () => {
  test('a damaged member is not looked at, and a damaged single file still is', async () => {
    const { fs, path } = store();
    fs.seed(path('cards/a.json'), '{ torn');
    fs.seed(path('journals/a.jsonl'), BAD_LINE);
    expect((await open(fs, 'top-level')).damaged).toEqual([]);
    fs.seed(path('counter.json'), '{ torn');
    expect((await open(fs, 'top-level')).damaged.map(d => d.file)).toEqual(['state/demo/counter.json']);
  });

  test('the default still checks every member (a doctor, fyd --check, the tests)', async () => {
    const { fs, path } = store();
    fs.seed(path('cards/a.json'), '{ torn');
    fs.seed(path('journals/a.jsonl'), BAD_LINE);
    const opened = await open(fs);
    expect(opened.damaged.map(d => d.file).toSorted()).toEqual([
      'state/demo/cards/a.json',
      'state/demo/journals/a.jsonl',
    ]);
  });
});

describe('a member read before the background job reached it is checked at that read', () => {
  test('a damaged json member is refused by sentence at its first read, and the plugin is told', async () => {
    const told: number[] = [];
    const { port, fs, path } = store({ changed: damage => told.push(damage.length) });
    fs.seed(path('cards/a.json'), '{"format":1,"count":"many"}');
    const read = await port.read(taskFile, 'a');
    expect(read.ok).toBe(false);
    expect(port.damaged().map(d => d.reason)).toEqual(['schema']);
    expect(told).toEqual([1]);
  });

  test('a damaged jsonl member is refused by every read path, never served', async () => {
    const { port, fs, path } = store();
    fs.seed(path('journals/a.jsonl'), BAD_LINE);
    await expect(port.records(journal, 'a')).rejects.toBeInstanceOf(StoreDamagedError);
    await expect(port.tail(journal, { name: 'a', maxBytes: 1024 })).rejects.toBeInstanceOf(StoreDamagedError);
    await expect(port.range(journal, { name: 'a', offset: 0, length: 1024 })).rejects.toBeInstanceOf(StoreDamagedError);
    await expect(
      (async () => {
        for await (const _ of port.lines(journal, 'a')) void _;
      })(),
    ).rejects.toBeInstanceOf(StoreDamagedError);
    expect(port.damaged().map(d => d.file)).toEqual(['state/demo/journals/a.jsonl']);
  });

  test('a damaged jsonl member whose refusal is narrower reads as empty and says so', async () => {
    const { port, fs, path } = store();
    fs.seed(path('soft/a.jsonl'), BAD_LINE);
    expect(await port.records(softJournal, 'a')).toEqual({ records: [], unreadable: 0 });
    expect(port.damaged()).toEqual([]);
    expect(port.narrowed().map(d => d.reason)).toEqual(['unparsable']);
  });

  test('a healthy member is inspected once, however many reads follow, and concurrent first reads share one pass', async () => {
    const { fs, path } = store();
    fs.seed(path('journals/a.jsonl'), GOOD);
    let passes = 0;
    const counted = {
      ...fs,
      streamBytes: (...args: Parameters<typeof fs.streamBytes>) => {
        passes += 1;
        return fs.streamBytes(...args);
      },
    };
    const port = createStatePort({ home: HOME, pluginId: 'demo', files, fs: counted });
    await Promise.all([
      port.records(journal, 'a'),
      port.records(journal, 'a'),
      port.tail(journal, { name: 'a', maxBytes: 100 }),
    ]);
    await port.records(journal, 'a');
    expect(passes).toBe(1);
  });

  test('a member that was damaged and then repaired reads again and clears the damage', async () => {
    const { port, fs, path } = store();
    fs.seed(path('journals/a.jsonl'), BAD_LINE);
    await expect(port.records(journal, 'a')).rejects.toBeInstanceOf(StoreDamagedError);
    fs.seed(path('journals/a.jsonl'), GOOD);
    expect((await port.records(journal, 'a')).records).toEqual([{ count: 1 }]);
    expect(port.damaged()).toEqual([]);
  });
});

describe('checkPage: the background walk of the members boot skipped', () => {
  async function drain(port: ReturnType<typeof store>['port'], limit: number) {
    const cursors: (StateCheckCursor | undefined)[] = [];
    let cursor: StateCheckCursor | undefined;
    let checked = 0;
    do {
      const page = await port.checkPage(cursor, limit);
      checked += page.checked;
      cursor = page.next;
      cursors.push(cursor);
    } while (cursor !== undefined && cursors.length < 100);
    return { checked, pages: cursors.length };
  }

  test('every member is looked at, a page at a time, and every damage is noted as a read would note it', async () => {
    const told: number[] = [];
    const { port, fs, path } = store({ changed: damage => told.push(damage.length) });
    for (let n = 0; n < 10; n += 1) fs.seed(path(`cards/c${String(n)}.json`), '{"format":1,"count":1}');
    fs.seed(path('cards/bad.json'), '{ torn');
    fs.seed(path('journals/ok.jsonl'), GOOD);
    fs.seed(path('journals/bad.jsonl'), BAD_LINE);
    fs.seed(path('soft/bad.jsonl'), BAD_LINE);
    const { checked, pages } = await drain(port, 4);
    expect(checked).toBe(11 + 2 + 1);
    expect(pages).toBeGreaterThan(3);
    expect(
      port
        .damaged()
        .map(d => d.file)
        .toSorted(),
    ).toEqual(['state/demo/cards/bad.json', 'state/demo/journals/bad.jsonl']);
    expect(port.narrowed().map(d => d.file)).toEqual(['state/demo/soft/bad.jsonl']);
    expect(told.at(-1)).toBe(2);
  });

  test('a member a read already verified is not looked at twice, and a healthy folder says nothing', async () => {
    const { port, fs, path } = store();
    fs.seed(path('journals/a.jsonl'), GOOD);
    await port.records(journal, 'a');
    expect((await port.checkPage(undefined, 100)).checked).toBe(0);
    expect(port.damaged()).toEqual([]);
  });
});

describe('StateCheck: one page per step, and a cursor that does not advance ends the walk', () => {
  const silent = {
    debug() {},
    info() {},
    warn() {},
    error() {},
    child() {
      return silent;
    },
  };

  test('walks every plugin in order and ends', async () => {
    const seen: string[] = [];
    const target = (plugin: string, pages: number) => {
      let left = pages;
      return {
        plugin,
        checkPage: async (cursor: StateCheckCursor | undefined) => {
          seen.push(`${plugin}:${String(cursor?.at ?? 0)}`);
          left -= 1;
          return left > 0 ? { next: { file: 0, at: (cursor?.at ?? 0) + 1 }, checked: 1 } : { checked: 1 };
        },
      };
    };
    const check = new StateCheck([target('a', 2), target('b', 1)], silent, 8);
    const steps: boolean[] = [];
    while (await check.step()) steps.push(true);
    expect(seen).toEqual(['a:0', 'a:1', 'b:0']);
    expect(steps).toHaveLength(2);
  });

  test('a page that leaves the cursor where it was never spins: that plugin is done', async () => {
    let calls = 0;
    const stuck = {
      plugin: 'stuck',
      checkPage: async () => {
        calls += 1;
        return { next: { file: 3, at: 7 }, checked: 0 };
      },
    };
    const check = new StateCheck([stuck], silent, 8);
    let steps = 0;
    while (await check.step()) steps += 1;
    expect(calls).toBe(2);
    expect(steps).toBe(1);
  });

  test('a plugin whose check throws is skipped and the rest are still checked', async () => {
    const warned: string[] = [];
    const log = { ...silent, warn: (message: string) => void warned.push(message) };
    let reached = false;
    const check = new StateCheck(
      [
        { plugin: 'bad', checkPage: async () => Promise.reject(new Error('disk gone')) },
        {
          plugin: 'good',
          checkPage: async () => {
            reached = true;
            return { checked: 0 };
          },
        },
      ],
      log,
      8,
    );
    while (await check.step());
    expect(reached).toBe(true);
    expect(warned).toEqual(['the background state check of a plugin stopped']);
  });
});

describe('the job and a reader at the same member at once', () => {
  test('share one inspection, and both see the damage when there is some', async () => {
    for (const [text, damaged] of [
      [GOOD, false],
      [BAD_LINE, true],
    ] as const) {
      const { fs, path } = store();
      fs.seed(path('journals/a.jsonl'), text);
      let passes = 0;
      const counted = {
        ...fs,
        streamBytes: (...args: Parameters<typeof fs.streamBytes>) => {
          passes += 1;
          return fs.streamBytes(...args);
        },
      };
      const port = createStatePort({ home: HOME, pluginId: 'demo', files, fs: counted });
      const [page, read] = await Promise.allSettled([port.checkPage(undefined, 100), port.records(journal, 'a')]);
      expect(passes).toBe(1);
      expect(page.status).toBe('fulfilled');
      expect(read.status).toBe(damaged ? 'rejected' : 'fulfilled');
      expect(port.damaged()).toHaveLength(damaged ? 1 : 0);
    }
  });
});
