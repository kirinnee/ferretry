/**
 * EVERY COMMAND A FERRET IS TAUGHT EXISTS. A ferret types what its start text says, so a verb or a flag that is gone but still taught breaks
 * every ferret at once. Read here from the words themselves: the instruction files of every plugin and core piece, against the REAL
 * generated verb table; and `fy agenda add`, whose old flags are gone, wherever the program or its docs name it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'bun:test';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import { declaredOptionNames } from '../../src/lib/option-guard.ts';
import { buildVerbTable } from '../../src/lib/verbs.ts';

const ROOT = new URL('../../../../', import.meta.url).pathname;

/** The files under `folder` a rule holds for: never the tests, a build's output or what is installed. */
function files(folder: string, wanted: (path: string) => boolean): readonly string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
    if (['node_modules', 'tests', 'dist', 'generated', '.git'].includes(entry.name)) continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...files(path, wanted));
    else if (wanted(path)) found.push(path);
  }
  return found;
}
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

const table = buildVerbTable(registry).entries;

/** Why a command as it stands in a text (`fy agenda show <id> --yaml > f`) cannot be run; undefined when it can. */
function problemOf(command: string): string | undefined {
  const words = command.split(/\s+/u).slice(1);
  const entry = table
    .filter(each => each.words.every((word, at) => words[at] === word))
    .toSorted((a, b) => b.words.length - a.words.length)[0];
  if (entry === undefined) return 'is no verb';
  // `fy agenda` alone is a verb too: a plain word behind it that begins one of its sub-verbs' places is a verb that is gone.
  const next = words[entry.words.length];
  const under = table.some(each => each.words.length > entry.words.length && each.words[0] === entry.words[0]);
  if (
    under &&
    (entry.args ?? []).every(arg => arg.name === 'verb') &&
    next !== undefined &&
    /^[a-z][a-z-]+$/u.test(next)
  )
    return `"${next}" is no verb under it`;
  const known = declaredOptionNames(entry.options);
  const strange = [...command.matchAll(/(?<=\s|\[)--?([a-zA-Z][\w-]*)/gu)]
    .map(match => match[1] as string)
    .find(name => !known.has(name));
  return strange === undefined ? undefined : `takes no --${strange}`;
}

describe('the commands a ferret is taught', () => {
  it('each command in an instruction file is a verb with those flags', () => {
    const texts = files('packages', path => /\/instructions\/[^/]+\.md$/u.test(path));
    const wrong: string[] = [];
    let named = 0;
    for (const path of texts)
      for (const match of read(path).matchAll(/(?:`|^\s*)(fy [a-z][^`\n|;]*)/gmu)) {
        named += 1;
        const command = (match[1] as string).split(/ [>&] | <</u)[0] as string;
        const problem = problemOf(command.trim());
        if (problem !== undefined) wrong.push(`${path}: ${command} ${problem}`);
      }
    should(texts.length).be.above(10);
    should(named).be.above(30);
    should(wrong).deepEqual([]);
  });

  it('says of a verb or a flag that is gone what is wrong with it', () => {
    should(problemOf('fy agenda add --file f')).be.undefined();
    should(problemOf('fy agenda add --kind todo')).equal('takes no --kind');
    should(problemOf('fy agenda add -k todo')).equal('takes no --k');
    should(problemOf('fy agenda merge A7 --into A3 --why x')).be.undefined();
    should(problemOf('fy agenda split A1')).equal('"split" is no verb under it');
    should(problemOf('fy frobnicate')).equal('is no verb');
  });

  it('`fy agenda add` is named with its file and nothing it had before, in the program and in its docs', () => {
    const wrong: string[] = [];
    let named = 0;
    for (const path of [
      ...files('packages', each => /\.(?:tsx?|md)$/u.test(each)),
      ...files('docs', each => each.endsWith('.md')),
      ...files('scripts', each => each.endsWith('.ts') && !each.endsWith('.test.ts')),
    ])
      for (const match of read(path).matchAll(/agenda add\b([^`)\n]*)/gu)) {
        named += 1;
        const strange = [...(match[1] as string).matchAll(/(?<=\s)--?([a-zA-Z][\w-]*)/gu)]
          .map(each => each[1] as string)
          .find(name => !['file', 'new', 'same-as', 'reason', 'json', 'help'].includes(name));
        if (strange !== undefined) wrong.push(`${relative('.', path)}: agenda add … --${strange}`);
      }
    should(named).be.above(20);
    should(wrong).deepEqual([]);
  });
});
