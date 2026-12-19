import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { consume, endFile, heartbeat, newPart } from './int-progress.ts';

// int-progress.ts prints a line per integration test FILE as it ends, live, from the shard logs parallel.sh only prints
// at the end: run 48233824032 was cancelled at its 60-minute cap with nothing in the job log after `bun install`.
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('a file ends at the next header, with its seconds and pass/fail counts', () => {
  const state = newPart('shard-3');
  expect(consume(state, '::group::packages/a/x.test.ts:\n(pass) one [1ms]\n(fail) two [2ms]\n', 0)).toEqual([]);
  expect(consume(state, '::group::packages/a/y.visual.test.ts:\n(pass) three\n', 38_000)).toEqual([
    '❌ shard-3 38s 1 pass 1 fail packages/a/x.test.ts',
  ]);
  expect(heartbeat(state, 50_000)).toBe(
    '⏳ shard-3 12s into packages/a/y.visual.test.ts (1 pass, 0 fail so far), 1 files done',
  );
  expect(consume(state, ' 1 pass\n', 60_000)).toEqual(['✅ shard-3 22s 1 pass 0 fail packages/a/y.visual.test.ts']);
});

test('a watchdog line is repeated and the file it ended is marked, by name', () => {
  const state = newPart('shard-6');
  consume(state, 'packages/b/slow.test.ts:\n(pass) a\n', 0);
  const out = consume(
    state,
    '\n❌ FILE TIMEOUT: packages/b/slow.test.ts ran for 1800 s (FY_TEST_FILE_SECONDS), so the run is killed.\n',
    1_800_000,
  );
  expect(out[0]).toBe(
    '❌ shard-6 ❌ FILE TIMEOUT: packages/b/slow.test.ts ran for 1800 s (FY_TEST_FILE_SECONDS), so the run is killed.',
  );
  expect(out[1]).toContain('⏱ shard-6 1800s 1 pass 0 fail packages/b/slow.test.ts ENDED BY A WATCHDOG');
  expect(endFile(state, 1_900_000)).toEqual([]);
});

test('a shard past its time budget warns once, naming its five slowest files, and never fails', () => {
  // Files f0..f6 take 1, 2, 3, ... s: the budget of 14 s is passed when f4 ends (15 s), and f5 and f6 add no warning.
  const state = newPart('shard-6', 14);
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < 7; i += 1) {
    out.push(...consume(state, `packages/p/f${String(i)}.test.ts:\n`, start * 1000));
    start += i + 1;
  }
  out.push(...consume(state, ' 3 pass\n', start * 1000));
  const warnings = out.filter(line => line.startsWith('::warning'));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain('shard-6 has run 15s of test files, past the 14 s budget');
  expect(warnings[0]).toContain('Slowest files: packages/p/f4.test.ts 5s, packages/p/f3.test.ts 4s');
  expect(warnings[0]?.split('Slowest files: ')[1]?.split(', ')).toHaveLength(5);
});

test('a line split across two reads is read once, whole', () => {
  const state = newPart('shard-1');
  consume(state, 'packages/c/z.test.ts:\n(pa', 0);
  consume(state, 'ss) a\n📝 chunk 1 of 2: exit 0, 5s, 1 files\n', 5_000);
  expect(state.pass).toBe(1);
  expect(state.files).toBe(1);
});

test('the follower prints each file and each shard end, then exits once every exit file is read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-int-progress-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'shard-1.log'), 'packages/a/x.test.ts:\n(pass) a\npackages/a/y.test.ts:\n(fail) b\n');
  writeFileSync(join(dir, 'shard-1.tsv'), 'shard-1\t1\t42\n');
  writeFileSync(join(dir, 'shard-2.log'), '');
  writeFileSync(join(dir, 'shard-2.tsv'), 'shard-2\t0\t3\n');
  const result = spawnSync('bun', [join(import.meta.dir, 'int-progress.ts'), dir, '300', 'shard-1', 'shard-2'], {
    encoding: 'utf8',
    timeout: 20_000,
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('✅ shard-1 0s 1 pass 0 fail packages/a/x.test.ts');
  expect(result.stdout).toContain('❌ shard-1 0s 0 pass 1 fail packages/a/y.test.ts');
  expect(result.stdout).toContain('🏁 shard-1 exit 1 after 42s, 2 files');
  expect(result.stdout).toContain('🏁 shard-2 exit 0 after 3s, 0 files');
});

test("bun's end-of-run failure summary is not counted against the last file of the run", () => {
  // The run's closing "1 tests failed:" block repeats every `(fail)` line AFTER the last file's group: it used to land on
  // that last file (run 48249982976 blamed three passing files, each the last of its chunk, for another file's failure).
  const state = newPart('shard-6');
  const out = consume(
    state,
    [
      '::group::packages/a/bad.test.ts:',
      '(pass) one [1ms]',
      '(fail) two [2ms]',
      '::endgroup::',
      '::group::packages/a/last.test.ts:',
      '(pass) three [1ms]',
      '::endgroup::',
      '',
      '1 tests failed:',
      '(fail) two [2ms]',
      ' 2 pass',
      '',
    ].join('\n'),
    10_000,
  );
  expect(out).toEqual([
    '❌ shard-6 0s 1 pass 1 fail packages/a/bad.test.ts',
    '✅ shard-6 0s 1 pass 0 fail packages/a/last.test.ts',
  ]);
});

test('the failure summary of a log with no group markers is not counted against the last file either', () => {
  const state = newPart('shard-6');
  const out = consume(
    state,
    'packages/a/last.test.ts:\n(pass) three\n\n1 tests failed:\n(fail) two [2ms]\n 2 pass\n',
    0,
  );
  expect(out).toEqual(['✅ shard-6 0s 1 pass 0 fail packages/a/last.test.ts']);
});
