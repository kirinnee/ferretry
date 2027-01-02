import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSync } from 'oxc-parser';

// A ferret can have Ferretry run a command for it. Such a command carries the ferret's name, or a start inside it would
// have no lead and nobody would be asked (docs/pack-mode.md). `config/program-starts.tsv` names every file of the daemon
// that starts a program and says whose words it runs; a start that is not in it is red here until somebody has looked.
//
// What counts as a start: `run`, `runBytes` or `start` on something called `…spawn`, `Bun.spawn`, a call of
// `node:child_process`, and a `StdioClientTransport` of the MCP kit. A file that takes a start from `node:child_process`
// and only hands it on under another name counts as one. A port handed on so is seen in its own file, where it starts.

const ROOT = join(import.meta.dir, '../../../../../..');
const TABLE = 'config/program-starts.tsv';
const PORT_CALLS = new Set(['run', 'runBytes', 'start']);
const NODE_CALLS = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']);
const GIVES_THE_NAME = /\b(?:TERMINAL_NAME_ENV|commandNameOf|commandName)\b/u;

type Node = { readonly type?: string; readonly [key: string]: unknown };
const asNode = (value: unknown): Node | undefined =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string' ? (value as Node) : undefined;
const nameOf = (node: Node | undefined): string =>
  node?.type === 'Identifier' || node?.type === 'PrivateIdentifier' ? String(node.name) : '';

/** The last name of what a method is called on: `spawn` of `this.deps.spawn`, of `spawn()` and of `spawn?.`. */
function lastName(node: Node | undefined): string {
  if (node?.type === 'MemberExpression') return nameOf(asNode(node.property));
  if (node?.type === 'CallExpression') return lastName(asNode(node.callee));
  if (node?.type === 'TSNonNullExpression' || node?.type === 'ChainExpression')
    return lastName(asNode(node.expression));
  return nameOf(node);
}

/** How many programs the text starts. */
function startsIn(file: string, text: string): number {
  if (!/spawn|child_process|StdioClientTransport/iu.test(text)) return 0;
  const ofNode = /^import (?!type )[^;]*? from '(?:node:)?child_process'/mu.test(text);
  let found = 0;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const each of value) visit(each);
      return;
    }
    const node = asNode(value);
    if (node === undefined) return;
    if (node.type === 'CallExpression') {
      const callee = asNode(node.callee);
      if (callee?.type === 'MemberExpression') {
        const method = nameOf(asNode(callee.property));
        const on = lastName(asNode(callee.object));
        if (PORT_CALLS.has(method) && /spawn$/iu.test(on)) found += 1;
        else if (on === 'Bun' && /^spawn(?:Sync)?$/u.test(method)) found += 1;
      } else if (ofNode && NODE_CALLS.has(nameOf(callee))) found += 1;
    }
    if (node.type === 'NewExpression' && nameOf(asNode(node.callee)) === 'StdioClientTransport') found += 1;
    for (const each of Object.values(node)) visit(each);
  };
  visit(parseSync(file, text).program);
  return found === 0 && ofNode ? 1 : found;
}

/** The daemon's own code: no test, no page, no command line of `fy`, no script. */
const isDaemon = (file: string): boolean =>
  /\.(?:ts|tsx|js|mjs)$/u.test(file) &&
  !/\/(?:tests?|testing|fixtures|app|cli|scripts|previews?)\//u.test(file) &&
  !file.endsWith('.test.ts');

const rows = readFileSync(join(ROOT, TABLE), 'utf8')
  .split('\n')
  .filter(line => line !== '' && !line.startsWith('#'))
  .map(line => line.split('\t'));

test('a start is seen however the port is reached', () => {
  const count = (text: string) => startsIn('x.ts', text);
  expect(count("await this.deps.spawn.start(program, args, { glob: '/**' });")).toBe(1);
  expect(count("kernel.spawn?.run('uname', []); spawn().runBytes('git', []); Bun.spawn(['ps']);")).toBe(3);
  expect(count('class A { #spawn; go() { this.#spawn.run(program, args); } }')).toBe(1);
  expect(count("import { execFile } from 'node:child_process'; execFile('id');")).toBe(1);
  // Taken from Node and handed on under another name.
  expect(count("import { spawn } from 'node:child_process'; const go = (start = spawn) => start('id');")).toBe(1);
  expect(count("import type { ChildProcess } from 'node:child_process'; let child: ChildProcess;")).toBe(0);
  expect(count('const link = new StdioClientTransport({ command });')).toBe(1);
  expect(count('wardenSpawner.list(); timer.start(); // spawn.run(x)')).toBe(0);
});

test('every file of the daemon that starts a program is in the table, with its number of starts', () => {
  const found: string[] = [];
  for (const file of new Bun.Glob('packages/{core,plugins}/**/*.{ts,tsx,js,mjs}').scanSync({ cwd: ROOT })) {
    if (file.includes('/node_modules/') || !isDaemon(file)) continue;
    const starts = startsIn(file, readFileSync(join(ROOT, file), 'utf8'));
    if (starts > 0) found.push(`${file}\t${starts}`);
  }
  expect(found.length).toBeGreaterThan(100);
  // Red here: look at the new start. Can a ferret choose its words? Then it carries the ferret's name, and the row says where.
  expect(found.sort()).toEqual(rows.map(([file, starts]) => `${file}\t${starts}`).sort());
});

test('a start with the words of a ferret carries its name, and the row says where', () => {
  for (const [file = '', , whose = '', note = ''] of rows) {
    expect(['ours', 'named', 'none'], file).toContain(whose);
    if (whose === 'none') expect(note.length, file).toBeGreaterThan(10);
    if (whose !== 'named') continue;
    for (const giver of note.split(' ')) {
      expect(existsSync(join(ROOT, giver)), `${file}: ${giver}`).toBe(true);
      expect(readFileSync(join(ROOT, giver), 'utf8'), giver).toMatch(GIVES_THE_NAME);
    }
  }
});

test('a file that runs git says how it keeps the repository’s own programs out', () => {
  for (const [file = '', , , , git = ''] of rows) {
    const text = existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), 'utf8') : '';
    if (/\b(?:run|runBytes|start)\(\s*'git'/u.test(text)) expect(git, file).not.toBe('-');
    if (git === 'closed list') expect(text, file).toContain('...HARDENED_GIT_ARGUMENTS');
    expect(git, file).not.toBe('');
  }
});
