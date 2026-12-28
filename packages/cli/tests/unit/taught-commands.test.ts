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

/**
 * EVERY COMMAND A TEXT TEACHES IS ONE THE PROGRAM PARSES: the verb exists and every flag written beside it is one of that verb's.
 * Read through the real verb table (`resolveVerb`), in every living page and text of the program. A line that cannot pass says
 * why in {@link ALLOWED}; an entry that says "24" is a debt that is counted down there, not a verdict.
 */
const GLOBAL_FLAGS = new Set([
  '--help',
  '-h',
  '--json',
  '--version',
  '--daemon',
  '--host',
  '--session',
  '--yes',
  '--quiet',
]);

/** What an allowed line is: the file, the words that start the command, and the reason this is right (or the round it is owed to). */
interface Allowed {
  readonly file: string;
  readonly starts: string;
  readonly why: string;
}

const ALLOWED: readonly Allowed[] = [
  // --- not in the verb table on purpose: they are answered before it, or are another program --------------------------------
  {
    file: '*',
    starts: 'acp',
    why: 'the hidden entry the agent protocol is started through; route.ts answers it before the verb table',
  },
  { file: '*', starts: 'help', why: 'the built-in help, answered by the shell before the verb table (run.ts)' },
  {
    file: 'packages/plugins/remotes/agent/',
    starts: 'register',
    why: 'the remote agent is its own program with its own words, not a verb of fy',
  },
  {
    file: 'packages/cli/src/lib/client.ts',
    starts: 'does not',
    why: 'a sentence in a template string that begins with the name of the program, not a command',
  },
  // --- the text says the command is GONE or never was: right as it stands --------------------------------------------------
  { file: 'docs/launch-settings.md', starts: 'ferret fast', why: 'says there is no such command' },
  {
    file: 'packages/core/ferrets/contract/ferret-settings.ts',
    starts: 'ferret fast',
    why: 'says the command does not exist',
  },
  {
    file: 'packages/plugins/plugin-host/contract/policy.ts',
    starts: 'plugin approve',
    why: 'says there is no such command',
  },
  { file: 'packages/plugins/accounts/cli/lib/commands.ts', starts: 'secret entry', why: 'says the spelling is gone' },
  { file: 'packages/plugins/voice/cli/index.ts', starts: 'stt', why: 'names what the default verb was called' },
  { file: 'docs/pairing.md', starts: 'browser eval', why: 'says it is not built yet' },
  { file: 'packages/core/kernel/manifest/types.ts', starts: 'catalog', why: 'an example of a bare group in a comment' },
  { file: 'packages/cli/src/lib/verbs.ts', starts: 'catalog', why: 'an example of a bare group in a comment' },
  { file: 'docs/standards/validation/index.md', starts: 'task new --limit', why: 'a bad input planted on purpose' },
  {
    file: 'packages/core/kernel/host/state/open-plugin-state.ts',
    starts: 'plugin reset',
    why: '24: no command resets a damaged plugin store',
  },
  {
    file: 'packages/core/kernel/host/wiring.ts',
    starts: 'plugin reset',
    why: '24: no command resets a damaged plugin store',
  },
  { file: 'docs/upgrade-step.md', starts: 'plugin reset', why: '24: no command resets a damaged plugin store' },
  { file: 'docs/account-model.md', starts: 'component', why: '24: no component verbs' },
  { file: 'docs/grants.md', starts: 'daemon adopt', why: '24: no such command' },
  { file: 'docs/security/held-pipes-same-user.md', starts: 'daemon adopt', why: '24: no such command' },
  { file: 'docs/agent-tools.md', starts: 'learning run', why: '24: no such command' },
  { file: 'docs/agent-tools.md', starts: 'plan', why: '24: no such command' },
  { file: 'docs/secrets.md', starts: 'secret clone', why: '24: no such command' },
  { file: 'docs/secrets.md', starts: 'secret limits', why: '24: the flags are --host and --program' },
  { file: 'docs/work-units.md', starts: 'task unit', why: '24: no such command' },
  { file: 'docs/standards/contributor-docs/common/templates.md', starts: 'session list', why: '24: no such command' },
  // --- THE MANIFEST TABLE IS BEHIND: the command or flag works (the shell reads it itself) and is not in the table yet: 24 ---
  {
    file: 'INSTALLATION.md',
    starts: 'pair --',
    why: '24: the flags of fy pair work, the manifest table does not list them yet',
  },
  {
    file: 'packages/plugins/access/cli/lib/pair/',
    starts: 'pair --',
    why: '24: the flags of fy pair work, the manifest table does not list them yet',
  },
  {
    file: 'docs/pairing.md',
    starts: 'pair --',
    why: '24: the flags of fy pair work, the manifest table does not list them yet',
  },
  {
    file: 'docs/',
    starts: 'check',
    why: '24: fy check is the name the repo gives its gates; the binary has no such verb yet',
  },
  {
    file: 'packages/plugins/tidy/contract/wire.ts',
    starts: 'gc --force',
    why: '24: a comment that names a flag fy gc does not have',
  },
  // --- A TEXT TEACHES A COMMAND THAT IS NOT THERE: each needs a decision (build it, or take the sentence out): 24 -----------
  { file: 'docs/agenda.md', starts: 'agenda list', why: '24: no such sub-verb' },
  { file: 'docs/agenda.md', starts: 'move', why: '24: no such verb (it is fy ferret move)' },
  { file: 'docs/agenda.md', starts: 'board lanes', why: '24: no such sub-verb' },
  { file: 'docs/pack-mode.md', starts: 'board lanes', why: '24: no such sub-verb' },
  { file: 'docs/board.md', starts: 'start --card', why: '24: fy start has no --card flag' },
  { file: 'docs/code-plugins.md', starts: 'plugin approve', why: '24: no such command' },
  { file: 'docs/agent-tools.md', starts: 'input', why: '24: no fy input verb' },
  { file: 'docs/input-requests.md', starts: 'input', why: '24: no fy input verb' },
  { file: 'docs/input-requests.md', starts: 'secret entry', why: '24: no such sub-verb' },
  { file: 'docs/secrets.md', starts: 'input', why: '24: no fy input verb' },
  { file: 'docs/secure-copy.md', starts: 'input', why: '24: no fy input verb' },
  { file: 'docs/notifications.md', starts: 'notify --ping', why: '24: fy notify has no --ping flag' },
  { file: 'packages/plugins/accounts/cli/lib/shared.ts', starts: 'input', why: '24: no fy input verb' },
  { file: 'packages/plugins/board/daemon/lib/work/fits-gate.ts', starts: 'task open-work', why: '24: no such verb' },
  { file: 'packages/plugins/board/manifest.ts', starts: 'board import', why: '24: no such sub-verb' },
  // --- version 4 names, right on version 4 (cornelius) ----------------------------------------------------------------------
  { file: 'docs/updating.md', starts: 'daemon update', why: 'typed on version 4, where that is the right name' },
  {
    file: 'docs/release-notes/5.0.0.md',
    starts: 'daemon update',
    why: 'typed on version 4, where that is the right name',
  },
];

/** The words of a written command up to the next `fy` on the line and up to a bare `--` (what follows is another program's). */
const ownWords = (words: readonly string[]): readonly string[] => {
  const next = words.indexOf('fy');
  const own = next === -1 ? words : words.slice(0, next);
  const bare = own.indexOf('--');
  return bare === -1 ? own : own.slice(0, bare);
};

const flagsOfEntry = (entry: {
  readonly options?: readonly { readonly flag: string }[];
  readonly alias?: string;
}): Set<string> => {
  const names = new Set(GLOBAL_FLAGS);
  const take = (options: readonly { readonly flag: string }[] | undefined): void => {
    for (const option of options ?? [])
      for (const found of option.flag.matchAll(/(?:^|[ ,])(-{1,2}[A-Za-z][A-Za-z0-9-]*)/gu))
        names.add(found[1] as string);
  };
  take(entry.options);
  if (entry.alias !== undefined) {
    const target = table.entries.find(candidate => candidate.line === entry.alias);
    take(target?.options);
  }
  return names;
};

/** Why a written command is not one this program parses, or `undefined`: the verb is unknown, a sub-verb is, or a flag is. */
const wrongWhy = (written: readonly string[], insideCode: boolean): string | undefined => {
  const own = ownWords(written);
  const end = own.findIndex(word => !/^[a-z][a-z0-9-]*$/u.test(word));
  const typed = end === -1 ? own : own.slice(0, end);
  if (typed.length === 0) return undefined;
  const flags = own
    .filter(word => /^--?[A-Za-z][A-Za-z0-9-]*(?:=.*)?$/u.test(word))
    .map(word => word.split('=')[0] as string);
  const first = typed[0] as string;
  // A word of prose after "fy" ("fy itself ...") is no command: only a known verb, or a word inside code, is judged.
  if (!insideCode) return undefined;
  const found = resolveVerb(table, [...typed, ...flags]);
  if (found.kind === 'unknown') {
    const group = table.entries.some(entry => typed.every((word, at) => entry.words[at] === word));
    return group ? undefined : `no verb "${typed.join(' ')}"`;
  }
  if (found.kind === 'subverb')
    return found.word === undefined ? undefined : `no sub-verb "${found.word}" of "${found.parent.words.join(' ')}"`;
  const known = flagsOfEntry(found.entry);
  const unknown = flags.find(flag => !known.has(flag) && !known.has(flag.replace(/^--no-/u, '--')));
  return unknown === undefined ? undefined : `"${found.entry.words.join(' ')}" has no flag ${unknown}`;
};

/**
 * Typed, not talked about: a line that starts with the program, or a command wrapped whole in one pair of backticks. A printed
 * sentence that happens to begin with "fy" ("fy shell fills it in") names no command, and neither does prose around a code span.
 */
const typedAt = (file: string, line: string, match: RegExpMatchArray): boolean => {
  const at = match.index ?? 0;
  const end = at + match[0].trimEnd().length;
  // A page's code block starts a line with the program; a wrapped line of a source comment can too, and is only a sentence.
  return (file.endsWith('.md') && startsCode(line)) || (line[at - 1] === '`' && line[end] === '`');
};
const startsCode = (line: string): boolean =>
  /^\s*(?:[$>] ?)?(?:fy|\$\{[\w.]*(?:bin|binary|BIN|BINARY)\}) /u.test(line);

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

  it('should find a command that is no verb, or has a flag its verb does not, and none in a good one', () => {
    for (const line of [
      'fy migrate wren',
      'fy task frobnicate F12',
      'fy task show F12 --nonsense',
      'fy models refresh',
    ])
      should(wrongWhy(ownWords(commandsIn(line)[0] ?? []), true)).be.a.String();
    for (const line of [
      'fy task show F12 --json',
      'fy login models refresh',
      'fy recommend shows what has room, then fy ferret move a1 -a runtime',
      'fy secret use --with TOKEN -- sh -c "x"',
      'fy task',
      'fy itself opens a browser',
    ])
      should(wrongWhy(ownWords(commandsIn(line)[0] ?? []), line.startsWith('fy itself') ? false : true)).equal(
        undefined,
        line,
      );
  });

  it('should teach only commands the program parses, in every living page and text, or say why in the allowed list', () => {
    // One file after the other, keeping only what is found: never every line of every page at once.
    const found: string[] = [];
    const used = new Set<Allowed>();
    for (const file of LIVING) {
      for (const { at, line } of linesOf(file)) {
        if (OF_VERSION_4.test(line) || SAYS_GONE.test(line)) continue;
        for (const match of line.matchAll(WRITTEN)) {
          const words = (match[1] as string)
            .replace(/[.:]+$/u, '')
            .trim()
            .split(' ');
          const why = wrongWhy(words, typedAt(file, line, match));
          if (why === undefined) continue;
          const command = ownWords(words).join(' ');
          const entry = ALLOWED.find(
            each =>
              (each.file === '*' || (each.file.endsWith('/') ? file.startsWith(each.file) : each.file === file)) &&
              command.startsWith(each.starts),
          );
          if (entry !== undefined) {
            used.add(entry);
            continue;
          }
          found.push(`${at} fy ${command.slice(0, 80)}: ${why}`);
        }
      }
    }
    // A cured line leaves its entry behind as a lie: an entry nothing needs any more is a finding, so the list only shrinks.
    for (const entry of ALLOWED)
      if (!used.has(entry) && !entry.why.startsWith('typed on version 4'))
        found.push(`allowed but not needed any more: ${entry.file} fy ${entry.starts}`);
    should(found).eql([]);
  });

  it('should give every allowed line a reason', () => {
    for (const entry of ALLOWED) should(entry.why.length).be.above(10, entry.file);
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
