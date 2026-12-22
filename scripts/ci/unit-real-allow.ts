/**
 * `config/unit-real-allow.txt` only shrinks. It names the unit test files that still start a real process or server or wait
 * on a real clock (`scripts/test/unit-real-guard.ts` refuses all three everywhere else). A line is `<kinds><TAB><file>`.
 *
 * Refused here: a line the base branch does not have (you cannot fix a new real wait by listing it), a file that is gone,
 * a kind nobody knows, and lines that are out of order or doubled.
 *
 *   bun scripts/ci/unit-real-allow.ts [--base <ref>]     (default: FY_CHECK_BASE, else origin/rebuild/5.0-after)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ALLOW_LIST = 'config/unit-real-allow.txt';
const KINDS: ReadonlySet<string> = new Set(['process', 'server', 'wait']);

export interface Allowed {
  readonly file: string;
  readonly kinds: readonly string[];
}

export const parseAllowList = (text: string): readonly Allowed[] =>
  text
    .split('\n')
    .filter(line => line !== '' && !line.startsWith('#'))
    .map(line => {
      const [kinds = '', file = ''] = line.split('\t');
      return { file, kinds: kinds.split(',') };
    });

/** What is wrong with the list, as sentences. `base` is the base branch's list, or undefined when it has none yet. */
export function problems(text: string, base: string | undefined, exists: (file: string) => boolean): readonly string[] {
  const rows = parseAllowList(text);
  const before = base === undefined ? undefined : new Map(parseAllowList(base).map(row => [row.file, row.kinds]));
  return rows.flatMap((row, index) => {
    const previous = rows[index - 1]?.file;
    const unknown = row.kinds.filter(kind => !KINDS.has(kind));
    const added = before === undefined ? [] : row.kinds.filter(kind => before.get(row.file)?.includes(kind) !== true);
    return [
      ...(unknown.length > 0 ? [`${row.file}: no such kind: ${unknown.join(', ')}`] : []),
      ...(previous !== undefined && previous >= row.file ? [`${row.file}: out of order or listed twice`] : []),
      ...(exists(row.file) ? [] : [`${row.file}: is gone, so delete its line`]),
      ...(added.length > 0
        ? [`${row.file}: a new real ${added.join(' and ')}. The list only shrinks: use a fake, or the integration tier`]
        : []),
    ];
  });
}

if (import.meta.main) {
  const root = join(import.meta.dir, '../..');
  const flag = process.argv.indexOf('--base');
  const ref = (flag === -1 ? process.env.FY_CHECK_BASE : process.argv[flag + 1]) || 'origin/rebuild/5.0-after';
  const shown = spawnSync('git', ['show', `${ref}:${ALLOW_LIST}`], { cwd: root, encoding: 'utf8' });
  const text = readFileSync(join(root, ALLOW_LIST), 'utf8');
  const found = problems(text, shown.status === 0 ? shown.stdout : undefined, file => existsSync(join(root, file)));
  for (const problem of found) console.error(`❌ ${ALLOW_LIST}: ${problem}`);
  if (found.length > 0) process.exit(1);
  console.log(`✅ ${ALLOW_LIST}: ${String(parseAllowList(text).length)} files left, none added since ${ref}`);
}
