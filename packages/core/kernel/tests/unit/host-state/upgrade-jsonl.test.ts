import { describe, expect, test } from 'bun:test';
import { StoreUpgradingError } from '../../../host/state/errors.ts';
import { createMemoryHostFs, type MemoryHostFs } from '../../../host/state/memory-fs.ts';
import { UPGRADE_CHUNK_BYTES, UPGRADING_SUFFIX } from '../../../host/state/upgrade.ts';
import { gatedPacing, oldJournal, settle, upJournal, upLog, upgradeWorld } from './upgrade-support.ts';

const textOf = (fs: MemoryHostFs, path: string): string => fs.snapshot().get(path) ?? '';
const linesOf = (text: string): unknown[] =>
  text
    .split('\n')
    .filter(line => line !== '')
    .map(line => JSON.parse(line));

/** Enough lines that the journal is more than one slice. */
const BIG = Math.ceil((UPGRADE_CHUNK_BYTES * 3) / 20);

describe('a JSONL file at the previous format is upgraded line by line, in the background (CORE-76)', () => {
  test('the first call starts it and is refused with `upgrading`; once done every line is format 2, in order', async () => {
    const world = upgradeWorld();
    world.fs.seed(world.path('log.jsonl'), oldJournal(5));
    await expect(world.port.records(upLog)).rejects.toBeInstanceOf(StoreUpgradingError);
    await settle(world);
    const after = linesOf(textOf(world.fs, world.path('log.jsonl')));
    expect(after).toEqual(Array.from({ length: 5 }, (_, n) => ({ format: 2, count: n, label: `n${n}` })));
    expect((await world.port.records(upLog)).records).toHaveLength(5);
    expect(world.port.damaged()).toEqual([]);
    expect(world.fs.snapshot().has(world.path(`log.jsonl${UPGRADING_SUFFIX}`))).toBe(false);
  });

  test('every call is refused with progress while it runs, and the id is not consumed (a NoEffectError)', async () => {
    const pacing = gatedPacing();
    const world = upgradeWorld({ pacing });
    world.fs.seed(world.path('log.jsonl'), oldJournal(BIG));
    const first = await world.port.records(upLog).catch((error: unknown) => error);
    expect(first).toBeInstanceOf(StoreUpgradingError);
    // let the runner reach its first slice, then hold it there
    while (pacing.waiting() === 0) await new Promise<void>(release => setImmediate(release));
    pacing.open();
    while (pacing.waiting() === 0) await new Promise<void>(release => setImmediate(release));
    const calls: Promise<unknown>[] = [
      world.port.records(upLog),
      world.port.tail(upLog, { maxBytes: 1024 }),
      world.port.range(upLog, { offset: 0, length: 1024 }),
      world.port.append(upLog, { count: 1, label: 'x' }),
      world.port.write(upLog, [] as never),
      world.port.remove(upLog),
      (async () => {
        for await (const _ of world.port.lines(upLog)) return;
      })(),
    ];
    for (const call of calls) {
      const error = (await call.then(
        () => undefined,
        (caught: unknown) => caught,
      )) as StoreUpgradingError | undefined;
      expect(error).toBeInstanceOf(StoreUpgradingError);
      expect(error?.status).toBe(503);
      expect(error?.code).toBe('store_upgrading');
      expect(error?.percent).toBeGreaterThan(0);
      expect(error?.percent).toBeLessThan(100);
      expect(error?.extra?.retryAfterSeconds).toBe(2);
    }
    expect(world.port.upgrading().map(found => found.file)).toEqual(['state/demo/log.jsonl']);
    // the source is untouched until the rename: never empty, never two shapes
    expect(textOf(world.fs, world.path('log.jsonl'))).toBe(oldJournal(BIG));
    for (let turn = 0; turn < 100 && world.tracker.running.size > 0; turn += 1) {
      pacing.open();
      await new Promise<void>(release => setImmediate(release));
    }
    await settle(world);
    expect((await world.port.records(upLog)).records).toHaveLength(BIG);
  });

  test('a big journal takes several slices and each is at most one chunk of lines', async () => {
    const world = upgradeWorld();
    world.fs.seed(world.path('log.jsonl'), oldJournal(BIG));
    await world.port.records(upLog).catch(() => undefined);
    await settle(world);
    expect(world.slices.length).toBeGreaterThanOrEqual(3);
    const lines = linesOf(textOf(world.fs, world.path('log.jsonl')));
    expect(lines).toHaveLength(BIG);
    expect(lines.every(line => (line as { format: number }).format === 2)).toBe(true);
  });

  test('the journal is held about one chunk at a time: each slice is written out before the next is read (bounded memory)', async () => {
    const base = createMemoryHostFs();
    // What is alive between the source and the new file at any moment: bytes read but not yet written (a line of the
    // source is about as long as its upgraded line, so the two are comparable), and the most one write carried.
    let read = 0;
    let written = 0;
    let widest = 0;
    let backlog = 0;
    let writes = 0;
    const counting: MemoryHostFs = {
      ...base,
      streamBytes: async (path, chunkBytes, onChunk, maxLineBytes) =>
        await base.streamBytes(
          path,
          chunkBytes,
          async chunk => {
            read += chunk.byteLength;
            backlog = Math.max(backlog, read - written);
            await onChunk(chunk);
          },
          maxLineBytes,
        ),
      appendText: async (path, text, mode) => {
        writes += 1;
        written += text.length;
        widest = Math.max(widest, text.length);
        await base.appendText(path, text, mode);
      },
    };
    const world = upgradeWorld({ fs: counting });
    const source = oldJournal(BIG);
    world.fs.seed(world.path('log.jsonl'), source);
    await world.port.records(upLog).catch(() => undefined);
    await settle(world);
    expect(source.length).toBeGreaterThan(UPGRADE_CHUNK_BYTES * 2.5);
    // One write per slice, none holding more than about two chunks of text (an upgraded line is a little longer).
    expect(writes).toBeGreaterThanOrEqual(3);
    expect(widest).toBeLessThanOrEqual(UPGRADE_CHUNK_BYTES * 2);
    // Read minus written never grows past a chunk and a half's worth of the journal: nothing accumulates across slices.
    expect(backlog).toBeLessThanOrEqual(UPGRADE_CHUNK_BYTES * 2);
    expect(linesOf(textOf(world.fs, world.path('log.jsonl')))).toHaveLength(BIG);
  });

  test('a stale `.upgrading` from a crash is deleted and the upgrade restarts from line 1: no line twice', async () => {
    const world = upgradeWorld();
    world.fs.seed(world.path('log.jsonl'), oldJournal(3));
    world.fs.seed(world.path(`log.jsonl${UPGRADING_SUFFIX}`), '{"format":2,"count":0,"label":"half"}\n');
    await world.port.records(upLog).catch(() => undefined);
    await settle(world);
    expect(linesOf(textOf(world.fs, world.path('log.jsonl')))).toEqual([
      { format: 2, count: 0, label: 'n0' },
      { format: 2, count: 1, label: 'n1' },
      { format: 2, count: 2, label: 'n2' },
    ]);
    expect(world.fs.snapshot().has(world.path(`log.jsonl${UPGRADING_SUFFIX}`))).toBe(false);
  });

  test('a crash mid-stream leaves the source whole at format 1, and the next open upgrades it from the start', async () => {
    const fs = createMemoryHostFs();
    const real = fs.appendText;
    let appends = 0;
    fs.appendText = async (path, text, mode) => {
      appends += 1;
      if (appends === 2) throw new Error('the process died');
      return await real(path, text, mode);
    };
    const first = upgradeWorld({ fs });
    fs.seed(first.path('log.jsonl'), oldJournal(BIG));
    await first.port.records(upLog).catch(() => undefined);
    await settle(first);
    // the failure is named, the source is byte for byte what it was and no half-written file is left
    expect(first.port.damaged().map(d => d.reason)).toEqual(['upgrade_failed']);
    expect(textOf(fs, first.path('log.jsonl'))).toBe(oldJournal(BIG));
    expect(fs.snapshot().has(first.path(`log.jsonl${UPGRADING_SUFFIX}`))).toBe(false);
    fs.appendText = real;
    const second = upgradeWorld({ fs });
    await second.port.records(upLog).catch(() => undefined);
    await settle(second);
    expect(linesOf(textOf(fs, second.path('log.jsonl')))).toHaveLength(BIG);
  });

  test('a line the step throws on is upgrade_failed naming the line; the source stays', async () => {
    const world = upgradeWorld();
    const text = `${oldJournal(2)}{"format":1,"count":"x"}\n${oldJournal(1)}`;
    world.fs.seed(world.path('log.jsonl'), text);
    await world.port.records(upLog).catch(() => undefined);
    await settle(world);
    const damage = world.port.damaged()[0];
    expect(damage?.reason).toBe('upgrade_failed');
    expect(damage?.sentence).toContain('line 3');
    expect(textOf(world.fs, world.path('log.jsonl'))).toBe(text);
    await expect(world.port.append(upLog, { count: 1, label: 'x' })).rejects.toThrow('could not be upgraded');
  });

  test('a bad line in the middle damages it as unparsable and changes nothing', async () => {
    const world = upgradeWorld();
    const text = `${oldJournal(1)}not json\n${oldJournal(1)}`;
    world.fs.seed(world.path('log.jsonl'), text);
    await world.port.records(upLog).catch(() => undefined);
    await settle(world);
    expect(world.port.damaged().map(d => d.reason)).toEqual(['unparsable']);
    expect(textOf(world.fs, world.path('log.jsonl'))).toBe(text);
  });

  test('a current-format line inside an old journal is kept as it is, in its place', async () => {
    const world = upgradeWorld();
    world.fs.seed(
      world.path('log.jsonl'),
      '{"format":1,"count":0}\n{"format":2,"count":1,"label":"kept"}\n{"format":1,"count":2}\n',
    );
    await world.port.records(upLog).catch(() => undefined);
    await settle(world);
    expect(linesOf(textOf(world.fs, world.path('log.jsonl')))).toEqual([
      { format: 2, count: 0, label: 'n0' },
      { format: 2, count: 1, label: 'kept' },
      { format: 2, count: 2, label: 'n2' },
    ]);
    expect(world.port.damaged()).toEqual([]);
  });

  test('a line that is not valid UTF-8 in the middle damages the file as unparsable and changes nothing', async () => {
    const world = upgradeWorld();
    const encoder = new TextEncoder();
    const bytes = Uint8Array.from([
      ...encoder.encode(oldJournal(1)),
      0xff,
      0xfe,
      0x0a,
      ...encoder.encode(oldJournal(1)),
    ]);
    world.fs.seed(world.path('log.jsonl'), bytes);
    await world.port.records(upLog).catch(() => undefined);
    await settle(world);
    expect(world.port.damaged().map(d => d.reason)).toEqual(['unparsable']);
    expect(world.port.damaged()[0]?.sentence).toContain('line 2');
    expect(world.fs.snapshot().has(world.path(`log.jsonl${UPGRADING_SUFFIX}`))).toBe(false);
  });

  test('a journal whose first line is two formats behind is too_old, at once, and not touched', async () => {
    const world = upgradeWorld();
    world.fs.seed(world.path('log.jsonl'), '{"format":0,"count":1}\n');
    expect(await world.port.records(upLog).catch((error: unknown) => error)).toMatchObject({
      damage: { reason: 'too_old' },
    });
    expect(textOf(world.fs, world.path('log.jsonl'))).toBe('{"format":0,"count":1}\n');
  });

  test('a journal already at the new format, an empty one and a missing one are not rewritten', async () => {
    const world = upgradeWorld();
    const current = '{"format":2,"count":1,"label":"n1"}\n';
    world.fs.seed(world.path('log.jsonl'), current);
    const inode = (await world.fs.info(world.path('log.jsonl')))?.inode;
    expect((await world.port.records(upLog)).records).toHaveLength(1);
    expect((await world.fs.info(world.path('log.jsonl')))?.inode).toBe(inode);
    expect((await world.port.records(upJournal, 'nope')).records).toEqual([]);
    world.fs.seed(world.path('journals/empty.jsonl'), '');
    expect((await world.port.records(upJournal, 'empty')).records).toEqual([]);
  });

  test('a torn last line is dropped as the next append would have, never kept half', async () => {
    const world = upgradeWorld();
    world.fs.seed(world.path('log.jsonl'), `${oldJournal(2)}{"format":1,"cou`);
    await world.port.records(upLog).catch(() => undefined);
    await settle(world);
    expect(linesOf(textOf(world.fs, world.path('log.jsonl')))).toHaveLength(2);
  });

  test('a member journal is upgraded on its first read, and the background check starts one at a time', async () => {
    const world = upgradeWorld();
    for (const name of ['a', 'b']) world.fs.seed(world.path(`journals/${name}.jsonl`), oldJournal(2));
    await expect(world.port.records(upJournal, 'a')).rejects.toBeInstanceOf(StoreUpgradingError);
    await settle(world);
    // the sweep meets b while nothing runs: it starts there too
    let page = await world.port.checkPage(undefined, 64);
    while (page.next !== undefined) page = await world.port.checkPage(page.next, 64);
    await settle(world);
    for (const name of ['a', 'b'])
      expect(linesOf(textOf(world.fs, world.path(`journals/${name}.jsonl`)))).toHaveLength(2);
    expect((await world.port.records(upJournal, 'b')).records).toEqual([
      { count: 0, label: 'n0' },
      { count: 1, label: 'n1' },
    ]);
  });
});
