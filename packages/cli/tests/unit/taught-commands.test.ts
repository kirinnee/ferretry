import { describe, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import { goneWord } from '../../src/lib/gone-words.ts';
import { buildVerbTable, resolveVerb } from '../../src/lib/verbs.ts';

/**
 * WHAT WE TEACH IS WHAT THERE IS. No page, text or sentence of the program names a command that is gone (it would send a
 * person or a ferret to a refusal), and every command a ferret's start text names is a verb of this very program. Read from
 * the source, so a renamed verb cannot leave its old name behind in a prompt.
 */
const ROOT = path.resolve(import.meta.dir, '../../../..');
const table = buildVerbTable(registry);
const lines = new Set(table.entries.filter(entry => entry.alias === undefined).map(entry => entry.words.join(' ')));
const declared = (words: readonly string[]): boolean => lines.has(words.join(' '));

/** Never walked: what is installed or built, and the rows themselves, which name old words on purpose. */
const SKIPPED = new Set(['node_modules', 'tests', 'generated', 'dist', 'fixtures', '.git']);
const filesOf = (folder: string, wanted: RegExp): readonly string[] =>
  existsSync(path.join(ROOT, folder))
    ? readdirSync(path.join(ROOT, folder), { withFileTypes: true }).flatMap(entry => {
        const file = path.join(folder, entry.name);
        if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : filesOf(file, wanted);
        return entry.isFile() && wanted.test(file) && !/\.test\./u.test(file) ? [file] : [];
      })
    : [];
const packages = ['packages/app', 'packages/cli', 'packages/std', 'packages/core', 'packages/plugins'];

/** The living pages: plans of the past (design, rebuild) and the notes of a release keep the words of their day. */
const LIVING = [
  'README.md',
  'INSTALLATION.md',
  'CLAUDE.md',
  ...filesOf('docs', /^docs\/(?!design\/|rebuild\/|release-notes\/).*\.md$/u),
  ...filesOf('.claude/skills', /\.md$/u),
  ...packages.flatMap(each => filesOf(each, /\.(?:tsx?|md)$/u)),
  // The lists of the gone words, and the notes of a move that name both, are the place for them.
].filter(file => !/cli\/src\/lib\/gone-[a-z-]+\.ts$|\/PENDING\.md$/u.test(file));

/** A command as written in a text: the program (or the variable that holds its name) and the words up to the end of the command. */
const WRITTEN = /(?<![\w/.@-])(?:fy|\$\{[\w.]*(?:bin|binary|BIN|BINARY)\}) ((?:[^\s`"'“”)(,;]+ ?)+)/gu;
/** A sentence about version 4 may name what version 4 had. */
const OF_VERSION_4 = /\bv4\b|[Vv]ersion 4|@4\b/u;
/** So may a sentence that says the command is gone: a page that tells what went names it. */
const SAYS_GONE = /\b(?:is|are) gone\b|\bno longer exists?\b/u;

const commandsIn = (line: string): readonly (readonly string[])[] =>
  [...line.matchAll(WRITTEN)].map(match =>
    (match[1] as string)
      .replace(/[.:]+$/u, '')
      .trim()
      .split(' '),
  );

const linesOf = (file: string): readonly { readonly at: string; readonly line: string }[] =>
  readFileSync(path.join(ROOT, file), 'utf8')
    .split('\n')
    .map((line, index) => ({ at: `${file}:${String(index + 1)}`, line }));

describe('the commands we teach', () => {
  it('should find a gone command in a text, in a sentence of the program and in a code block', () => {
    const gone = (line: string): boolean =>
      commandsIn(line).some(words => goneWord('fy', words, declared) !== undefined);
    for (const line of [
      'run `fy card show F12`.',
      '(update it: fy daemon update)',
      'fy daemon tunnel on',
      '`${bin} migrate <id>`',
    ])
      should(gone(line)).equal(true, line);
    for (const line of [
      'run `fy task show F12`',
      'fy update --check',
      'a fy card is no word here'.replace('fy card', 'fy-card'),
    ])
      should(gone(line)).equal(false, line);
  });

  it('should name no command that is gone, in any living page or text of the program', () => {
    should(LIVING.length).be.above(1_500);
    // One file after the other, and only what is found is kept: all lines at once would fill the memory.
    const found: string[] = [];
    for (const file of LIVING)
      for (const { at, line } of linesOf(file)) {
        if (OF_VERSION_4.test(line) || SAYS_GONE.test(line)) continue;
        for (const words of commandsIn(line))
          if (goneWord('fy', words, declared) !== undefined) found.push(`${at} fy ${words.slice(0, 4).join(' ')}`);
      }
    should(found).eql([]);
  });

  it('should name only verbs this program has, in every text a ferret is started with', () => {
    const texts = packages.flatMap(each => filesOf(each, /(?:^|\/)instructions\/[^/]+\.md$/u));
    should(texts.length).be.above(15);
    const missing = texts.flatMap(linesOf).flatMap(({ at, line }) =>
      commandsIn(line).flatMap(words => {
        const end = words.findIndex(word => !/^[a-z][a-z-]*$/u.test(word));
        const typed = end === -1 ? words : words.slice(0, end);
        if (typed.length === 0) return [];
        const found = resolveVerb(table, typed);
        const real = found.kind === 'verb' || (found.kind === 'subverb' && found.word === undefined);
        return real ? [] : [`${at} fy ${typed.join(' ')}`];
      }),
    );
    should(missing).eql([]);
  });
});
