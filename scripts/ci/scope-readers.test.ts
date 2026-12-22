import { beforeEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAY_READ, readsOf } from './scope-readers.ts';

// THE TEXT GATE (scope-readers.ts MAY_READ): a file it clears is never parsed into a tree. The one property that matters: a
// file with a reason is never cleared. Below, every spelling the analysis understands, then the real workspace.

const FILE = '/virtual/x.test.ts';
const reasonsOf = (source: string): string[] => readsOf(FILE, source, true, false);

/** How many of the sources a test showed had a reason: a spelling that never makes one proves nothing, so each test asks for some. */
let withReason = 0;
/** The gate never clears a source the analysis finds a reason in, and the gated answer is the analysis's. */
const caught = (source: string): void => {
  const reasons = reasonsOf(source);
  if (reasons.length > 0) {
    withReason += 1;
    expect(MAY_READ.test(source)).toBe(true);
  }
  expect(readsOf(FILE, source, true)).toEqual(reasons);
};
beforeEach(() => {
  withReason = 0;
});

const READ_NAMES = [
  'readFile',
  'readFileSync',
  'readdir',
  'readdirSync',
  'opendir',
  'opendirSync',
  'readlink',
  'readlinkSync',
  'statSync',
  'lstat',
  'lstatSync',
  'existsSync',
  'accessSync',
  'cp',
  'cpSync',
  'copyFile',
  'copyFileSync',
  'createReadStream',
  'globSync',
  'scan',
  'scanSync',
  'readTextFile',
  'openSync',
  'readv',
  'readvSync',
  'realpathSync',
]; // prettier-ignore
const FS_ONLY_NAMES = ['open', 'watch', 'file', 'exists', 'stat', 'access', 'glob', 'readText', 'realpath'];

test.each(READ_NAMES)('a call of %s is let through in every spelling', name => {
  caught(`${name}(somewhere);`);
  caught(`${name} (somewhere);`);
  caught(`${name}/* why */(somewhere);`);
  caught(`${name}<string>(somewhere);`);
  caught(`thing?.${name}?.(somewhere);`);
  caught(`thing.${name}(somewhere);`);
  expect(withReason).toBeGreaterThan(0);
});

test.each(FS_ONLY_NAMES)(
  'a call of %s on a file-system object, or bound from a file-system module, is let through',
  name => {
    for (const root of ['fs', 'fsp', 'fsPromises', 'promises', 'Bun'])
      caught(`import * as ${root} from 'node:fs'; ${root}.${name}(somewhere);`);
    caught(`Bun.${name}(somewhere);`);
    caught(`Bun .  ${name} (somewhere);`);
    caught(`fs.promises.${name}(somewhere);`);
    caught(`import { ${name} as grab } from 'node:fs'; grab(somewhere);`);
    caught(`const { ${name}: grab } = require('fs'); grab(somewhere);`);
    caught(`const grab = (await import('node:fs/promises')).${name}; grab(somewhere);`);
    expect(withReason).toBeGreaterThan(0);
  },
);

test.each(['fs', 'node:fs', 'fs/promises', 'node:fs/promises', 'bun'])(
  'a binding from the module %s is let through',
  module => {
    caught(`import * as f from '${module}'; f.anythingNew(somewhere);`);
    caught(`import f from "${module}"; f.anythingNew(somewhere);`);
    caught(`const f = require(\`${module}\`); f.anythingNew(somewhere);`);
    expect(withReason).toBeGreaterThan(0);
  },
);

test.each([
  'const here = import.meta.dir; readSomething(here);',
  'import . meta . url;',
  'const here = import.meta.dirname;',
  'const here = import.meta.path;',
  'const here = __dirname;',
  'const here = __filename;',
  'const here = process.cwd();',
  'const here = process ?. cwd();',
  'const here = process\n  .cwd();',
  'const here = Bun.main;',
])('an anchor is let through: %s', source => {
  caught(source);
  expect(withReason).toBe(1);
});

test('a spawn rooted at an anchor is a reason, and its anchor is what lets it through', () => {
  for (const spawn of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork', '$'])
    caught(`${spawn}(import.meta.dir);`);
  expect(withReason).toBe(8);
});

test.each([
  // Found by the Opus read of the change: spellings a gate that looked at call shapes cleared.
  "declare const fs: any;\ndeclare const p: string;\nfs['promises'].open(p);",
  'Bun.embeddedFiles[0].stat(p);',
  'const here = Bun\n            .main;',
  'const here = Bun /* entry */ .main;',
  'new cp;',
  'readFileSync // x\r(p);',
  'const here = process[cwd]();',
  'const here = new.target.path;',
  'fs.#q.open(p);',
  'fs.\u00e9t\u00e9.open(p);',
  'const f = re\\u0061dFileSync; f(p);',
])('a spelling the first gate missed is let through: %s', source => {
  const reasons = reasonsOf(source);
  // Whatever the analysis says, the gate may only clear what the analysis finds nothing in.
  if (reasons.length > 0) expect(MAY_READ.test(source)).toBe(true);
  expect(readsOf(FILE, source, true)).toEqual(reasons);
});

test('files that cannot read anything are cleared, and the analysis agrees', () => {
  for (const source of [
    "import { test, expect } from 'bun:test'; test('x', () => expect(1 + 1).toBe(2));",
    "import { spawn } from 'node:child_process'; spawn('ls', ['-l']); exec('x'); fork('y'); cwd: '/tmp'; const open = 1;",
    "const dialog = { open() {} }; dialog.open(); const note = 'the module'; // reads a file, then opens it",
    'const file = 1; const stat = 2; file + stat; const x = { exists: true };',
  ]) {
    expect(MAY_READ.test(source)).toBe(false);
    expect(reasonsOf(source)).toEqual([]);
    expect(readsOf(FILE, source, true)).toEqual([]);
  }
});

test('a file that does not parse still says so, gate or no gate', () => {
  const broken = 'const = ;';
  expect(readsOf(FILE, broken, true)[0]).toContain('could not be parsed');
  expect(readsOf(FILE, broken, true)).toEqual(reasonsOf(broken));
});

test('on the real workspace the gate never changes an answer (every 8th test and helper file of the plugins)', () => {
  const root = join(import.meta.dir, '..', '..');
  const files = execFileSync('git', ['ls-files', 'packages/plugins/**/*.ts', 'packages/plugins/**/*.tsx'], {
    cwd: root,
    maxBuffer: 1 << 28,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(file => /\/tests\//.test(file))
    .filter((_file, index) => index % 8 === 0);
  expect(files.length).toBeGreaterThan(300);
  let withReason = 0;
  for (const file of files) {
    const source = readFileSync(join(root, file), 'utf8');
    for (const isTest of [true, false]) {
      const gated = readsOf(join(root, file), source, isTest);
      expect(gated).toEqual(readsOf(join(root, file), source, isTest, false));
      if (gated.length > 0) withReason += 1;
    }
  }
  expect(withReason).toBeGreaterThan(0);
});
