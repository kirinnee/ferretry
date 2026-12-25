/**
 * The copy before an update on a REAL small file system (`scripts/test/full-disk/run.sh` mounts one): the room is counted
 * from what the disk says, so both rows run against a disk that really has too little.
 *   1. no room and the stored forms differ: the start is refused with one sentence, nothing in the home was changed;
 *   2. no room and the forms are the same: the start goes on without a copy and says so;
 *   3. no room to put a copy back: the old build stops before it moves anything, keeps the request, and puts the copy back once
 *      room is freed (this row frees the disk, so it is the LAST one).
 */
import { afterEach, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PUT_BACK_JOURNAL_PATH, PUT_BACK_REQUEST_PATH } from '../../../contract/copies.ts';
import { nodeCopyDisk } from '../../../host/adapters/copy-disk.ts';
import { copyBeforeStart, readLastBuild, serializeLastBuild } from '../../../host/backup/before-start.ts';
import { putBackBeforeStart } from '../../../host/backup/put-back.ts';

const small = process.env.FY_TEST_SMALL_DISK;
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const OLD = { version: '5.0.0', buildTime: 100, forms: 'forms-a' };
const put = (path: string, text: string | Buffer): void => {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  writeFileSync(path, text, { mode: 0o600 });
};

async function home(): Promise<string> {
  const root = await mkdtemp(`${small}/home-`);
  roots.push(root);
  const h = `${root}/home`;
  put(`${h}/home.json`, '{"format":1}');
  // 20 MB of data on a disk with 50 MB free: the copy plus its 64 MB reserve cannot fit
  put(`${h}/state/notes/big.bin`, Buffer.alloc(20 * 1024 * 1024, 7));
  put(`${h}/state/kernel/last-build.json`, serializeLastBuild({ format: 1, build: OLD, startedAt: 1, servedAt: 2 }));
  return h;
}

test.skipIf(small === undefined)(
  'no room, other forms: refused with the number to free, and nothing in the home changed',
  async () => {
    const h = await home();
    const before = readFileSync(`${h}/state/notes/big.bin`).length;
    const outcome = await copyBeforeStart({
      home: h,
      build: { ...OLD, buildTime: 200, forms: 'forms-b' },
      skips: [],
      nowMs: Date.UTC(2026, 11, 24, 15, 30, 0),
      disk: nodeCopyDisk(),
    });
    expect(outcome.kind).toBe('refused');
    if (outcome.kind === 'refused') {
      expect(outcome.sentence).toMatch(/MB/u);
      expect(outcome.sentence).toContain('Nothing was changed');
    }
    expect(existsSync(`${h}/backups`)).toBe(false);
    expect(readFileSync(`${h}/state/notes/big.bin`).length).toBe(before);
    expect((await readLastBuild(nodeCopyDisk(), h))?.build).toEqual(OLD);
  },
);

test.skipIf(small === undefined)(
  'no room, the same forms: it starts without a copy and says so, and records itself',
  async () => {
    const h = await home();
    const outcome = await copyBeforeStart({
      home: h,
      build: { ...OLD, buildTime: 200 },
      skips: [],
      nowMs: Date.UTC(2026, 11, 24, 15, 30, 0),
      disk: nodeCopyDisk(),
    });
    expect(outcome.kind).toBe('without-copy');
    if (outcome.kind === 'without-copy') expect(outcome.note).toMatch(/without a copy|no copy/iu);
    expect(
      readdirSync(h).includes('backups') ? readdirSync(`${h}/backups`).filter(n => /^\d{8}T/u.test(n)) : [],
    ).toEqual([]);
    expect((await readLastBuild(nodeCopyDisk(), h))?.build.buildTime).toBe(200);
  },
);

test.skipIf(small === undefined)(
  'no room to put a copy back: stopped before anything moves, the request stays, and it is put back once there is room',
  async () => {
    // the copy is made on a roomy disk, then the whole home is moved onto the small one
    const source = await mkdtemp(`${tmpdir()}/fy-putback-source-`);
    roots.push(source);
    const from = `${source}/home`;
    put(`${from}/home.json`, '{"format":1}');
    put(`${from}/state/notes/big.bin`, Buffer.alloc(20 * 1024 * 1024, 7));
    put(
      `${from}/state/kernel/last-build.json`,
      serializeLastBuild({ format: 1, build: OLD, startedAt: 1, servedAt: 2 }),
    );
    const made = await copyBeforeStart({
      home: from,
      build: { ...OLD, buildTime: 200, forms: 'forms-b' },
      skips: [],
      nowMs: Date.UTC(2026, 11, 24, 15, 30, 0),
      disk: nodeCopyDisk(),
    });
    if (made.kind !== 'copied') throw new Error('no copy was made');
    put(`${from}/state/notes/big.bin`, Buffer.alloc(21 * 1024 * 1024, 9));
    put(`${from}/${PUT_BACK_REQUEST_PATH}`, JSON.stringify({ format: 1, copy: made.name, for: OLD, at: 1 }));
    const root = await mkdtemp(`${small}/home-`);
    roots.push(root);
    const h = `${root}/home`;
    cpSync(from, h, { recursive: true });

    const input = {
      home: h,
      build: OLD,
      binary: 'fy',
      skips: [],
      formats: [],
      configs: [],
      nowMs: Date.UTC(2026, 11, 24, 15, 40, 0),
      disk: nodeCopyDisk(),
      sleep: async () => {},
    };
    const refused = await putBackBeforeStart(input);
    expect(refused.kind).toBe('stopped');
    if (refused.kind === 'stopped') {
      expect(refused.sentence).toMatch(
        /MB free to put your copy of your data back and there is \d+ MB\. Free \d+ MB or more, then start Ferretry again\. Nothing was changed\./u,
      );
    }
    expect(readFileSync(`${h}/state/notes/big.bin`).length).toBe(21 * 1024 * 1024);
    expect(existsSync(`${h}/${PUT_BACK_JOURNAL_PATH}`)).toBe(false);
    expect(existsSync(`${h}/${PUT_BACK_REQUEST_PATH}`)).toBe(true);
    expect(readdirSync(`${h}/backups`).some(name => name.startsWith('undone-'))).toBe(false);

    rmSync(`${small}/filler`);
    const done = await putBackBeforeStart(input);
    expect(done.kind).toBe('done');
    expect(readFileSync(`${h}/state/notes/big.bin`).length).toBe(20 * 1024 * 1024);
  },
);
