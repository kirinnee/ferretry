import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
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

  test("`all` (the default) checks every member: what a test asks for; a running daemon's full check is the background job", async () => {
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

  test('a strict pass clears only the marker and incarnation it began with: a member replaced mid-pass stays damaged', async () => {
    const { fs, path } = store();
    fs.seed(path('journals/a.jsonl'), BAD_LINE);
    await expect(
      createStatePort({ home: HOME, pluginId: 'demo', files, fs }).records(journal, 'a'),
    ).rejects.toBeInstanceOf(StoreDamagedError);
    const port = createStatePort({
      home: HOME,
      pluginId: 'demo',
      files,
      fs: {
        ...fs,
        streamBytes: (...args: Parameters<typeof fs.streamBytes>) => {
          fs.seed(path('journals/a.jsonl'), GOOD + GOOD);
          return fs.streamBytes(...args);
        },
      },
      initialDamage: [
        { file: 'state/demo/journals/a.jsonl', reason: 'unparsable', sentence: 'earlier damage' } as never,
      ],
    });
    fs.seed(path('journals/a.jsonl'), GOOD);
    await port.records(journal, 'a');
    expect(port.damaged().map(d => d.file)).toEqual(['state/demo/journals/a.jsonl']);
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

describe('a write or an append never goes over a member nobody has read (CORE-70 B1)', () => {
  // Boot looks at no member, so a damaged one the owner's data sits in must be looked at by the write itself.
  const Pair = z.strictObject({ count: z.number().int() });
  const cardV2 = defineState({ name: 'cardv2', path: 'cardsv2/*.json', store: 'json', format: 2, schema: Pair });
  const logV2 = defineState({ name: 'logv2', path: 'logsv2/*.jsonl', store: 'jsonl', format: 2, schema: Pair });
  const softCardV2 = defineState({
    name: 'softv2',
    path: 'softv2/*.json',
    store: 'json',
    format: 2,
    schema: Pair,
    onDamaged: { narrower: 'reads as empty' },
  });
  const all = [...files, cardV2, logV2, softCardV2] as const;
  const LOWER_JSON = '{"format":1,"count":41}';
  const LOWER_LINE = '{"format":1,"count":41}\n';
  const TORN_JSON = '{ torn';
  const TORN_LINE = '{"format":2,"count":1}\nnot json\n';
  const GOOD_V2_JSON = '{"format":2,"count":3}';
  const GOOD_V2_LINE = '{"format":2,"count":3}\n';

  const unread = (seed: [string, string][]) => {
    const { port, fs, path } = memoryStore({ files: all });
    for (const [relative, text] of seed) fs.seed(path(relative), text);
    return { port, fs, path };
  };
  const bytesAt = async (fs: ReturnType<typeof memoryStore>['fs'], at: string) => await fs.readText(at);

  for (const [what, text] of [
    ['a lower-format', LOWER_JSON],
    ['a torn', TORN_JSON],
  ] as const) {
    test(`write refuses ${what} json member that was never read, and leaves its bytes alone`, async () => {
      const { port, fs, path } = unread([['cardsv2/a.json', text]]);
      await expect(port.write(cardV2, { count: 1 }, 'a')).rejects.toBeInstanceOf(StoreDamagedError);
      expect(await bytesAt(fs, path('cardsv2/a.json'))).toBe(text);
      expect(port.damaged().map(d => d.file)).toEqual(['state/demo/cardsv2/a.json']);
    });
  }

  for (const [what, text] of [
    ['a lower-format', LOWER_LINE],
    ['a torn', TORN_LINE],
  ] as const) {
    test(`write and append refuse ${what} jsonl member that was never read, and leave its bytes alone`, async () => {
      const { port, fs, path } = unread([['logsv2/a.jsonl', text]]);
      await expect(port.append(logV2, { count: 1 }, 'a')).rejects.toBeInstanceOf(StoreDamagedError);
      await expect(port.write(logV2, [{ count: 1 }] as never, 'a')).rejects.toBeInstanceOf(StoreDamagedError);
      expect(await bytesAt(fs, path('logsv2/a.jsonl'))).toBe(text);
    });
  }

  test('a narrower member is refused the same way (never written over unread)', async () => {
    const { port, fs, path } = unread([['softv2/a.json', LOWER_JSON]]);
    await expect(port.write(softCardV2, { count: 1 }, 'a')).rejects.toBeInstanceOf(StoreDamagedError);
    expect(await bytesAt(fs, path('softv2/a.json'))).toBe(LOWER_JSON);
  });

  test('a healthy member is written and appended to, and is looked at once', async () => {
    const { port, fs, path } = unread([
      ['cardsv2/a.json', GOOD_V2_JSON],
      ['logsv2/a.jsonl', GOOD_V2_LINE],
    ]);
    await port.write(cardV2, { count: 4 }, 'a');
    await port.append(logV2, { count: 4 }, 'a');
    expect(await bytesAt(fs, path('logsv2/a.jsonl'))).toBe(`${GOOD_V2_LINE}{"format":2,"count":4}\n`);
    expect(port.damaged()).toEqual([]);
  });

  test('a member that does not exist yet is made by its first write', async () => {
    const { port, fs, path } = unread([]);
    await port.write(cardV2, { count: 1 }, 'new');
    await port.append(logV2, { count: 1 }, 'new');
    expect(await bytesAt(fs, path('logsv2/new.jsonl'))).toBe('{"format":2,"count":1}\n');
  });
});

describe('progress the doctor reports, and an over-cap member (CORE-70 N3, N6)', () => {
  test('countMembers is what the walk will look at, and StateCheck reports N of M until it finishes', async () => {
    const { port, fs, path } = store();
    for (let n = 0; n < 5; n += 1) fs.seed(path(`cards/c${String(n)}.json`), '{"format":1,"count":1}');
    fs.seed(path('journals/a.jsonl'), GOOD);
    expect(await port.countMembers()).toBe(6);
    const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };
    const check = new StateCheck(
      [{ plugin: 'demo', checkPage: port.checkPage, countMembers: port.countMembers }],
      silent,
      4,
    );
    expect(check.progress()).toEqual({ checked: 0, total: undefined, finished: false, stopped: [] });
    expect(await check.step()).toBe(true);
    expect(check.progress()).toEqual({ checked: 4, total: 6, finished: false, stopped: [] });
    expect(await check.step()).toBe(false);
    expect(check.progress()).toEqual({ checked: 6, total: 6, finished: true, stopped: [] });
  });

  test('a plugin whose walk throws is named in the progress', async () => {
    const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };
    const check = new StateCheck(
      [{ plugin: 'bad', checkPage: async () => Promise.reject(new Error('disk gone')) }],
      silent,
      4,
    );
    while (await check.step());
    expect(check.progress()).toMatchObject({ finished: true, stopped: ['bad'] });
  });

  test('an over-cap json member read is refused and noted as io damage, not left unsaid until the job arrives', async () => {
    const { port, fs, path } = store();
    fs.seed(path('cards/big.json'), `{"format":1,"count":1,"pad":"${'x'.repeat(5 * 1024 * 1024)}"}`);
    await expect(port.read(taskFile, 'big')).rejects.toBeInstanceOf(RangeError);
    expect(port.damaged().map(d => [d.file, d.reason])).toEqual([['state/demo/cards/big.json', 'io']]);
  });
});
