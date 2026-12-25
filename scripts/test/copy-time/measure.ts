/**
 * How long the copy before an update takes on this disk, for a home of a given size: `bun scripts/test/copy-time/measure.ts <MB> [folder]`.
 *
 * The home is made of what a real one holds: half of its bytes in a SQLite database (WAL mode, rows in the file), half in many
 * small JSON files. The copy is the real one (`copyBeforeStart` on the real disk adapter), judged WHOLE, so the time includes
 * the file count and size check and `quick_check` of every database from the copy. Then the new build "changes" every file
 * (rewrites it, and the database too) and the OLD build puts the copy back (`putBackBeforeStart`: every file set aside, every
 * file restored, every database checked): that is the second time. Prints one JSON line.
 * Fake bytes only; the home is made under `folder` (default: the temp folder) and removed at the end.
 */
import { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PUT_BACK_REQUEST_PATH } from '../../../packages/core/kernel/contract/copies.ts';
import { copyBeforeStart, serializeLastBuild } from '../../../packages/core/kernel/host/backup/before-start.ts';
import { putBackBeforeStart } from '../../../packages/core/kernel/host/backup/put-back.ts';
import { nodeCopyDisk } from '../../../packages/core/kernel/host/adapters/copy-disk.ts';

const megabytes = Number(process.argv[2]);
if (!Number.isFinite(megabytes) || megabytes <= 0) throw new Error('usage: measure.ts <MB> [folder]');
const parent = process.argv[3] ?? tmpdir();
const root = await mkdtemp(`${parent}/fy-copy-time-`);
const home = `${root}/home`;
try {
  mkdirSync(`${home}/state/kernel`, { recursive: true });
  mkdirSync(`${home}/state/board`, { recursive: true });
  mkdirSync(`${home}/state/notes`, { recursive: true });
  mkdirSync(`${home}/config`, { recursive: true });
  writeFileSync(`${home}/home.json`, '{"format":1}');
  writeFileSync(`${home}/config/host.yaml`, 'name: box\n');
  const old = { version: '5.0.0', buildTime: 100, forms: 'forms-a' };
  const next = { version: '5.0.0', buildTime: 200, forms: 'forms-b' };
  writeFileSync(
    `${home}/state/kernel/last-build.json`,
    serializeLastBuild({ format: 1, build: old, startedAt: 1, servedAt: 2 }),
  );
  const half = (megabytes * 1_000_000) / 2;
  const db = new Database(`${home}/state/board/board.sqlite`);
  db.run('PRAGMA journal_mode = WAL');
  db.run('CREATE TABLE t (n INTEGER, body BLOB)');
  const block = randomBytes(64 * 1024);
  db.run('BEGIN');
  for (let written = 0; written < half; written += block.length)
    db.run('INSERT INTO t VALUES (?, ?)', [written, block]);
  db.run('COMMIT');
  db.run('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  const small = randomBytes(8 * 1024);
  for (let written = 0, n = 0; written < half; written += small.length, n += 1) {
    mkdirSync(`${home}/state/notes/d${n % 64}`, { recursive: true });
    writeFileSync(`${home}/state/notes/d${n % 64}/f${n}.json`, small);
  }
  const started = performance.now();
  const outcome = await copyBeforeStart({
    home,
    build: next,
    skips: [],
    nowMs: Date.UTC(2026, 11, 24),
    disk: nodeCopyDisk(),
  });
  const seconds = (performance.now() - started) / 1000;
  // what the new build did to the home before it was judged unhealthy: every file written again, the database replaced
  const disk = nodeCopyDisk();
  for (const entry of await disk.walk(`${home}/state`))
    if (entry.kind === 'file' && !entry.path.startsWith('kernel/') && !entry.path.startsWith('board/'))
      writeFileSync(`${home}/state/${entry.path}`, randomBytes(entry.size));
  rmSync(`${home}/state/board/board.sqlite`, { force: true });
  rmSync(`${home}/state/board/board.sqlite-wal`, { force: true });
  writeFileSync(`${home}/state/board/board.sqlite`, randomBytes(4096));
  writeFileSync(
    `${home}/${PUT_BACK_REQUEST_PATH}`,
    JSON.stringify({ format: 1, copy: outcome.kind === 'copied' ? outcome.name : '', for: old, at: 1 }),
  );
  const backStarted = performance.now();
  const back = await putBackBeforeStart({
    home,
    build: old,
    binary: 'fy',
    skips: [],
    formats: [],
    configs: [],
    nowMs: Date.UTC(2026, 11, 24, 1),
    disk,
  });
  const backSeconds = (performance.now() - backStarted) / 1000;
  console.log(
    JSON.stringify({
      megabytes,
      outcome: outcome.kind,
      files: outcome.kind === 'copied' ? outcome.files : undefined,
      bytes: outcome.kind === 'copied' ? outcome.bytes : undefined,
      seconds: Math.round(seconds * 100) / 100,
      putBack: back.kind,
      putBackFiles: back.kind === 'done' ? back.restored : undefined,
      putBackSeconds: Math.round(backSeconds * 100) / 100,
      folder: parent,
    }),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
