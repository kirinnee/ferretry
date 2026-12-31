import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Refuses a comment or document line that gives who said it and when. Give the reason, not who said it and when.
 * `scripts/validate/no-owner-dates.sh` runs it; its test is `no-owner-dates.test.ts`.
 */

const ALLOWLIST = 'scripts/validate/no-owner-dates-allowlist.txt';
const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*';
const DATE = `(?:\\b20\\d\\d-[01]\\d-[0-3]\\d\\b|\\b${MONTH} [0-3]?\\d\\b|\\b[0-3]?\\d ${MONTH}\\b)`;
const WORD = '\\bowner\\b';
const TIES = new RegExp(`${WORD}.{0,70}${DATE}|${DATE}.{0,70}${WORD}`, 'i');
/** A clock value in test data (`2026-11-01T12:00:00.000Z`) is data, not a date written for a reader. */
const INSTANT = /\b20\d\d-[01]\d-[0-3]\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z?/g;
const TEXT = /\.(?:md|mdx|ts|tsx|mts|js|mjs|css|sh|yaml|yml|toml|nix|tsv|txt)$/;
const NEVER =
  /(?:^|\/)(?:bun\.lock|Changelog[^/]*|fixtures?\/|evidence\/)|(?:^|\/)scripts\/validate\/no-owner-dates[^/]*$/;

/** Whether a line of this file is prose: every line of a document, a comment or a test title in code. */
export function isProse(file: string, line: string): boolean {
  if (/\.mdx?$/.test(file)) return true;
  const text = line.trimStart();
  if (/^(?:\/\/|\/\*|\*|#)/.test(text)) return true;
  if (/^(?:it|test|describe)(?:\.\w+)?\(/.test(text)) return true;
  return /\s(?:\/\/|\/\*)\s/.test(line);
}

/** Whether one line is a violation. */
export function violates(file: string, line: string): boolean {
  if (!isProse(file, line)) return false;
  return TIES.test(line.replace(INSTANT, ' '));
}

type Declared = Readonly<{ paths: ReadonlySet<string>; errors: readonly string[] }>;

function readAllowlist(root: string): Declared {
  const errors: string[] = [];
  const paths = new Set<string>();
  const file = join(root, ALLOWLIST);
  if (!existsSync(file)) return { paths, errors: [`missing allowlist: ${ALLOWLIST}`] };
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((raw, index) => {
      const line = raw.trim();
      if (line === '' || line.startsWith('#')) return;
      const at = `${ALLOWLIST}:${String(index + 1)}`;
      const hash = line.indexOf('#');
      const path = (hash < 0 ? line : line.slice(0, hash)).trim();
      const reason = hash < 0 ? '' : line.slice(hash + 1).trim();
      if (reason === '') errors.push(`${at}: an entry needs a trailing '# <reason>' (${path})`);
      else if (/\s/.test(path)) errors.push(`${at}: a path has no spaces in it (${path})`);
      else if (/[*?[\]]/.test(path) || path.endsWith('/'))
        errors.push(`${at}: name the exact file, no globs or folders (${path})`);
      else if (paths.has(path)) errors.push(`${at}: duplicate entry (${path})`);
      else paths.add(path);
    });
  return { paths, errors };
}

export function check(root: string): { code: 0 | 1 | 2; out: string } {
  const declared = readAllowlist(root);
  if (declared.errors.length > 0) return { code: 2, out: declared.errors.map(error => `❌ ${error}`).join('\n') };
  const files = execFileSync('git', ['-C', root, 'ls-files', '-z'], { maxBuffer: 1 << 28 })
    .toString()
    .split('\0')
    .filter(file => file !== '' && TEXT.test(file) && !NEVER.test(file));
  const findings: string[] = [];
  const dirty = new Set<string>();
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }
    text.split('\n').forEach((line, index) => {
      if (line.length > 4000 || !violates(file, line)) return;
      dirty.add(file);
      if (!declared.paths.has(file)) findings.push(`${file}:${String(index + 1)}: ${line.trim().slice(0, 160)}`);
    });
  }
  const stale = [...declared.paths].filter(path => !dirty.has(path));
  if (findings.length === 0 && stale.length === 0)
    return {
      code: 0,
      out: `✅ no comment or doc line gives who said it and when (${String(declared.paths.size)} files still to rewrite)`,
    };
  const out: string[] = [];
  if (findings.length > 0) {
    out.push('❌ a comment or document line gives who said it and when:', ...findings.map(finding => `  ${finding}`));
    out.push('', 'Give the reason, not who said it and when.');
  }
  if (stale.length > 0) {
    out.push(`❌ ${ALLOWLIST} lists files that are clean now; delete these lines:`, ...stale.map(path => `  ${path}`));
  }
  return { code: 1, out: out.join('\n') };
}

if (import.meta.main) {
  const result = check(process.argv[2] ?? process.cwd());
  (result.code === 0 ? console.log : console.error)(result.out);
  process.exit(result.code);
}
