/**
 * Splits the perf tier's files across its processes by MEASURED SECONDS (`scripts/ci/perf-tier.sh`), so the processes
 * finish together. A split by file count gave 708 s against 354 s on one real run (CI run 50116011020): the two long
 * files sat in one process. The weights are `config/perf-seconds.tsv`, one `<file><TAB><seconds>` row per file, the
 * test seconds the last real `perf` job reported for it.
 *
 *   split   <processes> <weights.tsv> <file>...   prints `<process index><TAB><file>` for every file
 *   part    <i>/<n> <weights.tsv> <file>...   prints the files of part i (1-based) of n, one per line: the shard of one CI job
 *   refresh [--runs <n>] <weights.tsv> <junit.xml>...          rewrites the weights from the JUnit reports of a real run
 *
 * The split is the longest-first greedy one: files by weight, heaviest first, each to the process with the least so
 * far. A file with no row weighs the MEDIAN of the rows (a new file is neither free nor the heaviest), and with no
 * weights at all every file weighs the same. Ties go by path, so the same files always split the same way.
 * Every file is assigned to exactly one process: the caller checks the count and falls back to round-robin otherwise.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseCases } from './perf-junit.ts';

/** Seconds of test time per perf file, as a path to seconds map. */
export type Weights = ReadonlyMap<string, number>;

/** Reads `<file><TAB><seconds>` rows; `#` lines and blank lines are comments. A malformed row throws, never skips. */
export const parseWeights = (text: string): Weights => {
  const weights = new Map<string, number>();
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const cells = line.split('\t');
    const seconds = Number(cells[1]);
    if (cells.length !== 2 || !(cells[0] ?? '') || !Number.isFinite(seconds) || seconds < 0) {
      throw new Error(`perf weights line ${index + 1} is not "<file><TAB><seconds>": ${JSON.stringify(raw)}`);
    }
    if (weights.has(cells[0] as string)) throw new Error(`perf weights name ${cells[0]} twice (line ${index + 1})`);
    weights.set(cells[0] as string, seconds);
  }
  return weights;
};

const medianOf = (values: readonly number[]): number => {
  if (values.length === 0) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] as number;
};

/** One entry per process, each the files it runs (in the order given to it). */
export const splitByWeight = (files: readonly string[], weights: Weights, processes: number): string[][] => {
  const fallback = medianOf(files.flatMap(file => (weights.has(file) ? [weights.get(file) as number] : [])));
  const weightOf = (file: string): number => weights.get(file) ?? fallback;
  const bins = Array.from({ length: processes }, () => ({ load: 0, files: [] as string[] }));
  const heaviestFirst = [...files].sort((a, b) => weightOf(b) - weightOf(a) || a.localeCompare(b));
  for (const file of heaviestFirst) {
    let lightest = bins[0] as (typeof bins)[number];
    for (const bin of bins) {
      if (bin.load < lightest.load || (bin.load === lightest.load && bin.files.length < lightest.files.length))
        lightest = bin;
    }
    lightest.load += weightOf(file);
    lightest.files.push(file);
  }
  return bins.map(bin => bin.files);
};

/** Parses a part as `<i>/<n>` (1-based, i <= n); anything else is undefined, never a guess. */
export const parsePart = (text: string): { readonly index: number; readonly count: number } | undefined => {
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/u.exec(text);
  if (match === null) return undefined;
  const index = Number(match[1]);
  const count = Number(match[2]);
  return index <= count ? { index, count } : undefined;
};

/** The files of part `index` (1-based) of `count`: the same longest-first split the processes use, so the parts end together and their union is every file exactly once. */
export const partFiles = (files: readonly string[], weights: Weights, index: number, count: number): string[] =>
  splitByWeight(files, weights, count)[index - 1] ?? [];

/** The weights table from real JUnit reports: each file's test seconds, averaged over `runs` real runs (one run`s two processes are two reports), one decimal, sorted by path. */
export const weightsFromReports = (xmls: readonly string[], runs = 1): string => {
  const seconds = new Map<string, number>();
  for (const xml of xmls) {
    for (const test of parseCases(xml)) {
      const file = test.file.replace(/^\.\//, '');
      if (file !== '') seconds.set(file, (seconds.get(file) ?? 0) + test.ms / 1000);
    }
  }
  const rows = [...seconds]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, s]) => `${file}\t${(s / runs).toFixed(1)}`);
  return `${HEADER}${rows.join('\n')}\n`;
};

const HEADER = `# Test seconds per perf file, from a real \`perf\` job (scripts/ci/perf-split.ts splits the files across the perf
# processes by these numbers; the same file swings 2-3x between CI runs, so this is the MEAN of the runs it was refreshed from: 4 nightly runs of 2026-12-22). Refresh from the
# perf-results artifacts of several runs (--runs is how many runs the reports cover; a nightly run has one perf-results-<part>
# artifact per part, a ci.yaml run one perf-results; one directory per artifact, so one run is its parts side by side):
#   gh run download <run> -p 'perf-results*' -D /tmp/perf/<run> ; bun scripts/ci/perf-split.ts refresh --runs <n> config/perf-seconds.tsv /tmp/perf/*/*/attempt-1/process-*/junit.xml
# A file without a row weighs the median row; a row naming no file fails scripts/ci/perf-split.test.ts.
`;

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'split') {
    const [count, weightsPath, ...files] = rest;
    const processes = Number(count);
    if (!Number.isInteger(processes) || processes < 1 || weightsPath === undefined || files.length === 0) {
      console.error('usage: perf-split.ts split <processes> <weights.tsv> <file>...');
      process.exit(2);
    }
    const weights = existsSync(weightsPath) ? parseWeights(readFileSync(weightsPath, 'utf8')) : new Map();
    for (const [index, share] of splitByWeight(files, weights, processes).entries()) {
      for (const file of share) console.log(`${index}\t${file}`);
    }
  } else if (command === 'part') {
    const [spec, weightsPath, ...files] = rest;
    const part = parsePart(spec ?? '');
    if (part === undefined || weightsPath === undefined || files.length === 0) {
      console.error('usage: perf-split.ts part <i>/<n> <weights.tsv> <file>...   (1 <= i <= n)');
      process.exit(2);
    }
    const weights = existsSync(weightsPath) ? parseWeights(readFileSync(weightsPath, 'utf8')) : new Map();
    for (const file of partFiles(files, weights, part.index, part.count)) console.log(file);
  } else if (command === 'refresh') {
    const runsFlag = rest[0] === '--runs' ? Number(rest[1]) : 1;
    const [weightsPath, ...reports] = rest[0] === '--runs' ? rest.slice(2) : rest;
    if (weightsPath === undefined || reports.length === 0 || !Number.isInteger(runsFlag) || runsFlag < 1) {
      console.error('usage: perf-split.ts refresh [--runs <n>] <weights.tsv> <junit.xml>...');
      process.exit(2);
    }
    writeFileSync(
      weightsPath,
      weightsFromReports(
        reports.map(path => readFileSync(path, 'utf8')),
        runsFlag,
      ),
    );
  } else {
    console.error(
      'usage: perf-split.ts split <processes> <weights.tsv> <file>... | part <i>/<n> <weights.tsv> <file>... | refresh [--runs <n>] <weights.tsv> <junit.xml>...',
    );
    process.exit(2);
  }
}
