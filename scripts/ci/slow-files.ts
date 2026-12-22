#!/usr/bin/env bun
/**
 * THE 30-SECOND FILE GATE. A test file over 30 s of measured test time must be split, given a fake clock, or cut (owner order,
 * 2026-12-21: "each of this should be under 10 minute"; one slow file sets a whole group's wall time). Measured seconds live in
 * config/test-seconds.tsv; the files already over the line when this gate landed are listed in config/slow-files.txt, each with the
 * seconds it may NOT grow past, so the list is a ratchet: it can only shrink.
 *
 *   check              the table vs the list. FAILS (names the file) when a file is over 30 s and not listed, or a listed file
 *                      grew past its cap. A listed file now under 30 s, or deleted, is a warning: delete its line.
 *   junit <xml...>     the same rule over a real run's JUnit reports (so a new file the table has never seen is caught on its
 *                      first slow run). `quick.sh --judge` runs it over the unit and scripts reports.
 *   prune              delete the lines whose file is gone or now measures 30 s or less (what the warnings ask for).
 *   init               rewrite config/slow-files.txt from the table (one-time; a cut shrinks it by deleting lines by hand).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { junitSeconds, normalize, parseTable, TABLE_PATH } from './test-seconds.ts';

export const SLOW_FILE_SECONDS = 30;
/** A shared runner's noise: a listed file fails a real run only past this multiple of its cap (the table gate is exact). */
export const RUN_HEADROOM = 1.5;
export const ALLOW_PATH = 'config/slow-files.txt';

/** file -> the most seconds it may take; a bad row throws. */
export const parseAllow = (text: string): Map<string, number> => {
  const out = new Map<string, number>();
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const [cap, file] = line.split('\t');
    if (!file || !Number.isFinite(Number(cap)))
      throw new Error(`${ALLOW_PATH}:${index + 1}: expected "<seconds><TAB><file>", got "${line}"`);
    out.set(file, Number(cap));
  }
  return out;
};

/** The allow list's text without the lines of files that are gone or no longer slow (comments and the rest are kept as they are). */
export const prune = (
  text: string,
  measured: ReadonlyMap<string, number>,
  exists: (file: string) => boolean,
): { text: string; dropped: string[] } => {
  const dropped: string[] = [];
  const kept = text.split('\n').filter(line => {
    if (line.trim() === '' || line.startsWith('#')) return true;
    const file = line.split('\t')[1] ?? '';
    const seconds = measured.get(file);
    const stale = !exists(file) || (seconds !== undefined && seconds <= SLOW_FILE_SECONDS);
    if (stale) dropped.push(file);
    return !stale;
  });
  return { text: kept.join('\n'), dropped };
};

export interface Verdict {
  readonly failures: string[];
  readonly warnings: string[];
}

/** `measured`: file -> seconds from a table or a run. `exists` says whether a file is still in the tree. */
export const judge = (
  measured: ReadonlyMap<string, number>,
  allow: ReadonlyMap<string, number>,
  exists: (file: string) => boolean = () => true,
): Verdict => {
  const failures: string[] = [];
  const warnings: string[] = [];
  for (const [file, seconds] of [...measured].sort((a, b) => b[1] - a[1])) {
    if (seconds <= SLOW_FILE_SECONDS || !exists(file)) continue;
    const cap = allow.get(file);
    if (cap === undefined)
      failures.push(
        `${file} takes ${Math.round(seconds)} s, over the ${SLOW_FILE_SECONDS} s a test file may take: split it, give it a fake clock, or cut it (no sleeps where a condition can be waited for)`,
      );
    else if (seconds > cap)
      failures.push(
        `${file} grew to ${Math.round(seconds)} s; ${ALLOW_PATH} lets it take ${cap} s at most, and that number only goes down`,
      );
  }
  for (const [file] of allow) {
    const seconds = measured.get(file);
    if (!exists(file)) warnings.push(`${file} is gone: delete its line from ${ALLOW_PATH}`);
    else if (seconds !== undefined && seconds <= SLOW_FILE_SECONDS)
      warnings.push(`${file} is now ${Math.round(seconds)} s: delete its line from ${ALLOW_PATH}`);
  }
  return { failures, warnings };
};

const tableSeconds = (): Map<string, number> => {
  const table = parseTable(readFileSync(TABLE_PATH, 'utf8'));
  const out = new Map<string, number>();
  for (const rows of table.values()) for (const [file, seconds] of rows) out.set(file, (out.get(file) ?? 0) + seconds);
  return out;
};

const report = (verdict: Verdict): number => {
  for (const warning of verdict.warnings) console.warn(`⚠️  ${warning}`);
  for (const failure of verdict.failures) console.error(`❌ ${failure}`);
  if (verdict.failures.length === 0)
    console.log(`✅ no test file is over ${SLOW_FILE_SECONDS} s except the ones ${ALLOW_PATH} caps`);
  return verdict.failures.length === 0 ? 0 : 1;
};

const main = (): number => {
  const [command, ...args] = process.argv.slice(2);
  const allow = existsSync(ALLOW_PATH) ? parseAllow(readFileSync(ALLOW_PATH, 'utf8')) : new Map<string, number>();
  if (command === 'check') return report(judge(tableSeconds(), allow, existsSync));
  if (command === 'junit' && args.length > 0) {
    const measured = new Map<string, number>();
    for (const xml of args)
      for (const [file, seconds] of junitSeconds(readFileSync(xml, 'utf8')))
        measured.set(normalize(file), (measured.get(normalize(file)) ?? 0) + seconds);
    // a run only measures the files it ran: a listed file it did not run is not stale
    // and a real run is noisier than the committed table, so a listed file gets RUN_HEADROOM over its cap before it fails
    const ran = new Map(
      [...allow].filter(([file]) => measured.has(file)).map(([file, cap]) => [file, cap * RUN_HEADROOM] as const),
    );
    return report(judge(measured, ran, existsSync));
  }
  if (command === 'prune') {
    const result = prune(readFileSync(ALLOW_PATH, 'utf8'), tableSeconds(), existsSync);
    writeFileSync(ALLOW_PATH, result.text);
    console.log(`${ALLOW_PATH}: dropped ${result.dropped.length} lines`);
    return 0;
  }
  if (command === 'init') {
    const rows = [...tableSeconds()]
      .filter(([file, seconds]) => seconds > SLOW_FILE_SECONDS && existsSync(file))
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([file, seconds]) => `${Math.ceil(seconds)}\t${file}`);
    writeFileSync(
      ALLOW_PATH,
      `# Test files over ${SLOW_FILE_SECONDS} s of measured test time when scripts/ci/slow-files.ts landed: <seconds it may NOT grow past><TAB><file>.\n# A ratchet. A cut or a fake clock deletes a line; nothing is ever added (split the file instead). Refresh the seconds from a real run with\n# scripts/ci/test-seconds.ts refresh; a file that fell under ${SLOW_FILE_SECONDS} s is a warning until its line is gone.\n${rows.join('\n')}\n`,
    );
    console.log(`${ALLOW_PATH}: ${rows.length} files`);
    return 0;
  }
  console.error('usage: slow-files.ts check | junit <xml...> | prune | init');
  return 2;
};

if (import.meta.main) process.exit(main());
