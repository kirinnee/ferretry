/**
 * Reads bun's JUnit reports for the perf tier (`scripts/ci/perf-tier.sh`). Prints tab-separated lines, no JSON:
 * the caller is a bash script.
 *
 *   failed  <junit>...            file <TAB> milliseconds <TAB> test name        one line per FAILED test
 *   slowest <n> <junit>...        milliseconds <TAB> file <TAB> test name        the n slowest tests, slowest first
 *   reported <junit>...           file                                           each file that reported at least one test
 *   times   <file> <junit>...     milliseconds <TAB> pass|FAIL|skip <TAB> name   every test of one file
 *   merge   <out> <exits.tsv>     writes <out>: every file's report in one, from `exit-status <TAB> junit <TAB> file` lines
 *
 * `merge` is how a share that ran one process per file (scripts/ci/perf-run-files.sh) reads as one report. A file whose
 * process exited non-zero and whose report names no failed test (a crash, a stall kill, a leak the sweep found, a file
 * that did not load) gets ONE synthetic failed case, so the caller names it instead of letting it pass by omission.
 *
 * A report that does not exist or does not parse contributes nothing: the caller treats "the process failed and
 * no failed test was named" as "the whole share failed", so a crash can never read as a pass.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

type Verdict = 'pass' | 'FAIL' | 'skip';
interface Case {
  readonly file: string;
  readonly name: string;
  readonly ms: number;
  readonly verdict: Verdict;
}

const unescape = (text: string): string =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&');

const attributes = (text: string): Record<string, string> => {
  const found: Record<string, string> = {};
  for (const [, key, value] of text.matchAll(/([\w:-]+)="([^"]*)"/g)) found[key as string] = unescape(value as string);
  return found;
};

/** Every test case of one report. Exported for the test. */
export const parseCases = (xml: string): Case[] => {
  const cases: Case[] = [];
  for (const match of xml.matchAll(/<testcase\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attrs = attributes(match[1] ?? '');
    const body = match[2] ?? '';
    const failed = /<(failure|error)\b/.test(body);
    const skipped = /<skipped\b/.test(body);
    cases.push({
      file: attrs.file ?? '',
      name: attrs.name ?? '',
      ms: Math.round(Number(attrs.time ?? '0') * 1000),
      verdict: failed ? 'FAIL' : skipped ? 'skip' : 'pass',
    });
  }
  return cases;
};

const load = (paths: readonly string[]): Case[] =>
  paths.flatMap(path => (existsSync(path) ? parseCases(readFileSync(path, 'utf8')) : []));

const escape = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** One report from many: each report's body, plus a synthetic failure for a process that failed with none named. */
export const mergeReports = (entries: readonly { status: number; xml: string | undefined; file: string }[]): string => {
  const bodies = entries.map(({ status, xml, file }) => {
    const body = (xml ?? '').replace(/<\?xml[^>]*\?>/g, '').replace(/<\/?testsuites\b[^>]*>/g, '');
    const named = xml !== undefined && parseCases(xml).some(c => c.verdict === 'FAIL');
    if (status === 0 || named) return body;
    const why = xml === undefined ? 'no report' : 'a report with no failed test';
    return `${body}\n<testsuite name="${escape(file)}" tests="1" failures="1"><testcase name="the process exited ${status} (${why})" classname="perf-run-files" time="0" file="${escape(file)}" line="0"><failure type="ProcessFailed" /></testcase></testsuite>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n${bodies.join('\n')}\n</testsuites>\n`;
};

const [command, ...rest] = process.argv.slice(2);
const line = (...cells: (string | number)[]): void => {
  console.log(cells.map(cell => String(cell).replace(/[\t\r\n]+/g, ' ')).join('\t'));
};

if (import.meta.main) {
  if (command === 'failed') {
    for (const c of load(rest).filter(c => c.verdict === 'FAIL')) line(c.file, c.ms, c.name);
  } else if (command === 'slowest') {
    const [count, ...paths] = rest;
    const limit = Number(count);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('slowest needs a positive count');
    for (const c of [...load(paths)].sort((a, b) => b.ms - a.ms).slice(0, limit)) line(c.ms, c.file, c.name);
  } else if (command === 'reported') {
    for (const file of new Set(load(rest).map(c => c.file))) line(file);
  } else if (command === 'merge') {
    const [out, list] = rest;
    if (out === undefined || list === undefined) throw new Error('merge needs <out> <exits.tsv>');
    const entries = readFileSync(list, 'utf8')
      .split('\n')
      .filter(row => row !== '')
      .map(row => {
        const [status, path, file] = row.split('\t');
        return {
          status: Number(status),
          xml: existsSync(path as string) ? readFileSync(path as string, 'utf8') : undefined,
          file: file as string,
        };
      });
    writeFileSync(out, mergeReports(entries));
  } else if (command === 'times') {
    const [file, ...paths] = rest;
    for (const c of load(paths).filter(c => c.file === file)) line(c.ms, c.verdict, c.name);
  } else {
    console.error(
      'usage: perf-junit.ts failed <junit>... | slowest <n> <junit>... | reported <junit>... | times <file> <junit>... | merge <out> <exits.tsv>',
    );
    process.exit(2);
  }
}
