#!/usr/bin/env bun
/**
 * THE FULL VERSIONS OF THE TESTS THAT HAVE ONE (config/full-tests.txt). Some tests run a sample in the blocking run (30 of 300 seeds, 25 of 200
 * rounds) and the whole family when `FY_TEST_FULL=1`. Nothing ran the full counts until the nightly job (int-after.yaml, `full-counts`).
 *
 *   bun scripts/ci/full-tests.ts check          Static: every listed file exists; every test file that mentions FY_TEST_FULL, or imports the
 *                                               runtimes blocking sample, is listed (a new full version cannot be forgotten)
 *   bun scripts/ci/full-tests.ts run <int|unit> run the listed files of one tier with FY_TEST_FULL=1, the tier's own bun config; exit 1 if any fails
 *
 * Integration files run with the CI timeout (--timeout 120000) and side by side in groups of FY_FULL_PARALLEL (default 4).
 */
import { existsSync, readFileSync } from 'node:fs';

export const LIST_PATH = 'config/full-tests.txt';

export interface FullTest {
  readonly tier: 'unit' | 'int';
  readonly file: string;
}

export const parseList = (text: string): FullTest[] =>
  text
    .split('\n')
    .filter(line => line.trim() !== '' && !line.startsWith('#'))
    .map(line => {
      const [tier, file] = line.split('\t');
      if ((tier !== 'unit' && tier !== 'int') || !file)
        throw new Error(`${LIST_PATH}: bad row "${line}" (want <unit|int><TAB><file>)`);
      return { tier, file };
    });

/** A test file needs a row when its source reads FY_TEST_FULL or imports the blocking sample that does. */
export const needsRow = (source: string): boolean =>
  /FY_TEST_FULL|support\/(?:blocking-sample|nested-family)/u.test(source);

export const problems = (
  listed: readonly FullTest[],
  tests: ReadonlyMap<string, string>,
  exists: (f: string) => boolean,
): string[] => {
  const out: string[] = [];
  const names = new Set(listed.map(t => t.file));
  for (const t of listed) {
    if (!exists(t.file)) out.push(`${LIST_PATH}: ${t.file} does not exist; delete the row`);
    else if (!tests.has(t.file) || !needsRow(tests.get(t.file) ?? ''))
      out.push(`${LIST_PATH}: ${t.file} no longer reads FY_TEST_FULL; delete the row`);
  }
  for (const [file, source] of tests)
    if (needsRow(source) && !names.has(file))
      out.push(
        `${file} has a full version (FY_TEST_FULL) that nothing runs: add "${/\/tests\/unit\//u.test(file) ? 'unit' : 'int'}<TAB>${file}" to ${LIST_PATH}`,
      );
  return out;
};

const trackedTests = (): Map<string, string> => {
  const files = Bun.spawnSync(['git', 'ls-files', '*.test.ts', '*.test.tsx'])
    .stdout.toString()
    .split('\n')
    // a product test of a package, not a repo script's own test
    .filter(file => /^packages\/.*\/tests\/(?:unit|integration)\//u.test(file));
  return new Map(files.filter(f => existsSync(f)).map(f => [f, readFileSync(f, 'utf8')] as const));
};

const main = async (): Promise<number> => {
  const [command, tier] = process.argv.slice(2);
  const listed = parseList(readFileSync(LIST_PATH, 'utf8'));
  if (command === 'check') {
    const found = problems(listed, trackedTests(), existsSync);
    for (const p of found) console.error(`❌ ${p}`);
    if (found.length === 0)
      console.log(
        `✅ every test with a full version (FY_TEST_FULL) is in ${LIST_PATH}: ${String(listed.length)} files`,
      );
    return found.length === 0 ? 0 : 1;
  }
  if (command === 'run' && (tier === 'unit' || tier === 'int')) {
    const files = listed.filter(t => t.tier === tier).map(t => t.file);
    const config = tier === 'int' ? 'bunfig.int.toml' : 'bunfig.unit.toml';
    const width = Number(process.env.FY_FULL_PARALLEL ?? '4');
    let red = 0;
    const queue = [...files];
    const worker = async (): Promise<void> => {
      for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
        const started = Date.now();
        const child = Bun.spawn(
          ['bun', 'test', `./${file}`, `--config=${config}`, ...(tier === 'int' ? ['--timeout', '120000'] : [])],
          {
            env: { ...process.env, FY_TEST_FULL: '1' },
            stdout: 'pipe',
            stderr: 'pipe',
          },
        );
        const [out, err, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        const seconds = Math.round((Date.now() - started) / 1000);
        if (code === 0) console.log(`✅ ${file} (${String(seconds)} s)`);
        else {
          red += 1;
          console.log(`❌ ${file} (${String(seconds)} s, exit ${String(code)})\n${out}\n${err}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(width, files.length)) }, worker));
    console.log(
      red === 0
        ? `✅ ${String(files.length)} full-count ${tier} files green`
        : `❌ ${String(red)} of ${String(files.length)} full-count ${tier} files failed`,
    );
    return red === 0 ? 0 : 1;
  }
  console.error('usage: full-tests.ts check | run <int|unit>');
  return 2;
};

if (import.meta.main) process.exit(await main());
