/**
 * THE FILES THE PROGRAM KEEPS UNDER `state/` THAT NO SCHEMA RECORD COVERS (the breaking gate, round 23).
 *
 * `config/store-schemas.tsv` records the shape of what a plugin keeps through `defineState`. A file written by hand under `state/`
 * (`writeFile('state/…json')`) has no such record, so a change of its form breaks the data a person already has with nothing red.
 * This check finds every `state/<path>.json(l)` TEXT the program's own sources (no tests, no app, no generated code) spell, and asks
 * that each be one of two things: a file the ledger names (`<plugin>:<path under state/<plugin>/>`), or a line of
 * `config/stored-files-allowed.tsv` (path, then the reason it has no schema record: sealed by the vault, a form the kernel owns …).
 * A new file with neither is red; an allowed line for a file no source spells any more is red too, so the list only shrinks.
 *
 * Not seen, said openly: a path put together at run time (a template with a variable folder), a file written without the word `state/`,
 * and what is INSIDE an allowed file (that is its own owner's schema, or none: the reason says which).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Check, Finding } from '../gen/lib/check.ts';

export const LEDGER = 'config/store-schemas.tsv';
export const ALLOWED = 'config/stored-files-allowed.tsv';

export interface Spelled {
  readonly path: string;
  readonly file: string;
}

/**
 * The ledger's file places as patterns over the WHOLE path. An id is `<plugin>:<name>`; the file lies at `state/<plugin>/<name>`, or at
 * `state/<name>` when the name already carries its folder (`updates:update/latest.json` is `state/update/latest.json`). A `*` in an id
 * is one path piece. The PLUGIN is part of the place: `board:answers.json` does not make `state/kernel/answers.json` known.
 */
export const ledgerNames = (tsv: string): readonly RegExp[] =>
  tsv
    .split('\n')
    .slice(1)
    .map(line => (line.split('\t')[0] ?? '').split('#')[0] ?? '')
    .filter(id => id.includes(':'))
    .flatMap(id => {
      const [plugin = '', ...rest] = id.split(':');
      const name = rest.join(':');
      const source = (path: string): RegExp =>
        new RegExp(`^${path.replace(/[.+?^$()|[\]\\{}]/gu, '\\$&').replace(/\*/gu, '[^/]+')}$`, 'u');
      return [source(`state/${plugin}/${name}`), ...(name.includes('/') ? [source(`state/${name}`)] : [])];
    });

export const allowedOf = (text: string): ReadonlyMap<string, string> =>
  new Map(
    text
      .split('\n')
      .filter(line => line.trim() !== '' && !line.startsWith('#') && !line.startsWith('path\t'))
      .map(line => {
        const [path, ...reason] = line.split('\t');
        return [path ?? '', reason.join('\t')] as const;
      }),
  );

/** Pure: the findings, one sentence each. */
export const judge = (
  spelled: readonly Spelled[],
  ledger: readonly RegExp[],
  allowed: ReadonlyMap<string, string>,
): readonly string[] => {
  const found: string[] = [];
  const paths = new Map<string, string>();
  for (const each of spelled) if (!paths.has(each.path)) paths.set(each.path, each.file);
  for (const [path, file] of paths) {
    // A text with a variable or a star in it stands for one path piece there.
    const place = path.replace(/\$\{[^}]*\}/gu, 'x').replace(/\*/gu, 'x');
    if (ledger.some(each => each.test(place))) continue;
    const reason = allowed.get(path);
    if (reason === undefined)
      found.push(
        `${path} (spelled in ${file}) is kept under state/ but no record of ${LEDGER} names it and ${ALLOWED} has no line for it: give it a schema record (defineState), or add a line with the reason it has none`,
      );
    else if (reason.trim() === '')
      found.push(`${ALLOWED} names ${path} with no reason: say why it has no schema record`);
  }
  for (const path of allowed.keys())
    if (!paths.has(path)) found.push(`${ALLOWED} names ${path}, which no source spells any more: remove the line`);
  return found;
};

const PATTERN = '[\'"`]state/[A-Za-z0-9_./${}*-]*\\.jsonl?[\'"`]';

/** Every `state/….json(l)` text of the program's sources. */
export const spelledIn = (run: (args: readonly string[]) => string): readonly Spelled[] =>
  run([
    'grep',
    '-I',
    '-o',
    '-n',
    '-E',
    PATTERN,
    '--',
    'packages',
    ':(exclude)**/tests/**',
    ':(exclude)**/*.test.*',
    ':(exclude)**/app/**',
    ':(exclude)**/generated/**',
  ])
    .split('\n')
    .filter(Boolean)
    .flatMap(line => {
      const [file, , ...text] = line.split(':');
      const path = text.join(':').slice(1, -1);
      return file === undefined || !path.startsWith('state/') ? [] : [{ path, file }];
    });

const gitIn =
  (root: string) =>
  (args: readonly string[]): string => {
    try {
      return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
    } catch {
      return '';
    }
  };

const CHECK = 'stored-files';

export const check: Check = {
  name: CHECK,
  summary:
    'a file kept under state/ has a schema record in config/store-schemas.tsv or a line with its reason in config/stored-files-allowed.tsv',
  async run(ctx) {
    const read = (file: string): string =>
      existsSync(join(ctx.root, file)) ? readFileSync(join(ctx.root, file), 'utf8') : '';
    const lines = judge(spelledIn(gitIn(ctx.root)), ledgerNames(read(LEDGER)), allowedOf(read(ALLOWED)));
    return lines.map((message): Finding => ({ check: CHECK, where: ALLOWED, message }));
  },
};

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..', '..');
  const read = (file: string): string => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : '');
  const lines = judge(spelledIn(gitIn(root)), ledgerNames(read(LEDGER)), allowedOf(read(ALLOWED)));
  for (const line of lines) console.error(`❌ stored-files: ${line}`);
  process.exit(lines.length === 0 ? 0 : 1);
}
