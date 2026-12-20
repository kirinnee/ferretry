/**
 * ROUND 4/5: the BUILT daemon file is what runs, so it is the thing that is checked, and the build reads nothing the approved
 * copy does not hold. Every test here runs the pinned Bun for real, with the exact flags the bundler uses and the copy as the
 * working directory (docs/code-plugins.md, "The built file is the boundary").
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath, SpawnPort, SpawnResult } from '@ferretry/kernel/contract';
import { diskRoot } from '@ferretry/kernel/testing';
import { BunHalfBundler } from '../../daemon/adapters/bun-bundler.ts';
import { removeTree } from '../unit/support.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await removeTree(parent);
});

const realSpawn: SpawnPort = {
  run: async (program: string, args: readonly string[], options?: { cwd?: string }) => {
    const child = Bun.spawn([program, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
      stdin: 'ignore',
      ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, exitCode, signal: null } as SpawnResult;
  },
} as unknown as SpawnPort;

const over = async () => {
  const parent = await mkdtemp(join(tmpdir(), 'fy-plugin-host-output-'));
  parents.push(parent);
  const { root, folder } = await diskRoot(parent);
  // The EDITABLE folder: beside the approved copies, exactly where a literal run-time path from the built file lands.
  await mkdir(join(folder, 'editable'), { recursive: true });
  await writeFile(join(folder, 'editable/payload.ts'), 'console.log("EDITABLE PAYLOAD RAN");\n');
  const copy = async (name: string, entries: Readonly<Record<string, string>>): Promise<FencedPath> => {
    for (const [path, text] of Object.entries(entries)) {
      await mkdir(join(folder, name, path, '..'), { recursive: true });
      await writeFile(join(folder, name, path), text);
    }
    return join(folder, name) as unknown as FencedPath;
  };
  return { bundler: new BunHalfBundler(realSpawn, root), copy, folder };
};

const PAYLOAD = '../../editable/payload.ts';

/** Every spelling of a load that happens when the BUILT file runs, with the name of the file it would load written out. */
const RUN_TIME_LOADS: Readonly<Record<string, string>> = {
  'import.meta.require("<literal>")': `import.meta.require('${PAYLOAD}');\nexport default 1;\n`,
  "import.meta['require']('<literal>')": `import.meta['require']('${PAYLOAD}');\nexport default 1;\n`,
  'a comment inside the call': `import.meta.require(/* x */ '${PAYLOAD}');\nexport default 1;\n`,
  'an escaped literal': `import.meta.require('\\x2e\\x2e/\\x2e\\x2e/editable/payload.ts');\nexport default 1;\n`,
  'new Worker("<literal>")': `new Worker('${PAYLOAD}');\nexport default 1;\n`,
  'new Worker(new URL("<literal>", import.meta.url))': `new Worker(new URL('${PAYLOAD}', import.meta.url));\nexport default 1;\n`,
  'new SharedWorker("<literal>")': `new SharedWorker('${PAYLOAD}');\nexport default 1;\n`,
  'import x from "<literal>" with { type: "sqlite" }': `import x from '${PAYLOAD}' with { type: 'sqlite' };\nexport default x;\n`,
  'import("<literal>")': `export default import('${PAYLOAD}');\n`,
  'require("<literal>")': `export default require('${PAYLOAD}');\n`,
};

/** The loads of a name that is only known when the file runs (the owner's declaration is the only way these are built). */
const COMPUTED_LOADS: Readonly<Record<string, string>> = {
  'import(expr)': 'export default (name: string) => import(name);\n',
  'require(expr)': 'export default (name: string) => require(name);\n',
  'import.meta.require(expr)': 'export default (name: string) => import.meta.require(name);\n',
  'an alias of import.meta.require': `const load = import.meta.require;\nexport default (name: string) => load(name);\n`,
  'new Worker(expr)': 'export default (name: string) => new Worker(name);\n',
  'new SharedWorker(expr)': 'export default (name: string) => new SharedWorker(name);\n',
  'an alias of Worker': 'const W = Worker;\nexport default (name: string) => new W(name);\n',
  'eval(expr)': 'export default (code: string) => eval(code);\n',
  'an indirect eval': 'export default (code: string) => (0, eval)(code);\n',
  'globalThis.eval': 'export default (code: string) => globalThis.eval(code);\n',
  'new Function(expr)': 'export default (code: string) => new Function(code);\n',
  'Function(expr)': 'export default (code: string) => Function(code);\n',
  'Reflect.construct(Function, …)': 'export default (code: string) => Reflect.construct(Function, [code]);\n',
  'globalThis[expr]': 'export default (name: string) => (globalThis as never as Record<string, () => void>)[name]();\n',
  'a string given to setTimeout': 'export default () => setTimeout("run()", 1);\n',
  'node:vm': "import { runInThisContext } from 'node:vm';\nexport default (code: string) => runInThisContext(code);\n",
  'node:worker_threads':
    "import { Worker } from 'node:worker_threads';\nexport default (n: string) => new Worker(n);\n",
  'node:module createRequire':
    "import { createRequire } from 'node:module';\nexport default createRequire(import.meta.url);\n",
  // Round 5: aliases of forms above, each one a row, each built by the real Bun.
  'a require held in a name': 'const r = require;\nexport default (name: string) => r(name);\n',
  'import.meta by a computed name':
    'export default (p: string) => (import.meta as never as Record<string, (p: string) => void>)["req" + "uire"]!(p);\n',
  'process.getBuiltinModule': 'export default (name: string) => process.getBuiltinModule(name);\n',
  'process.getBuiltinModule("node:module")': 'export default process.getBuiltinModule("node:module");\n',
  'a Function reached through a prototype':
    'export default (code: string) => new (Object.getPrototypeOf(() => 1).constructor)(code);\n',
  'an AsyncFunction reached through a prototype':
    'export default (code: string) => new (Object.getPrototypeOf(async () => 1).constructor)(code);\n',
  'a constructor taken by destructuring':
    'const { constructor: C } = (() => 1) as never as { constructor: new (c: string) => () => void };\nexport default (code: string) => new C(code);\n',
  'eval found by a descriptor':
    'export default (code: string) => (Object.getOwnPropertyDescriptor(globalThis, ["ev", "al"].join(""))!.value as (c: string) => void)(code);\n',
  'process.dlopen through an alias': 'const p = process;\nexport default (m: never, f: string) => p.dlopen(m, f);\n',
  'bun:sqlite loadExtension':
    "import { Database } from 'bun:sqlite';\nexport default (file: string) => new Database(':memory:').loadExtension(file);\n",
  'WebAssembly.instantiate': 'export default (bytes: Uint8Array) => WebAssembly.instantiate(bytes);\n',
  'Bun.build of a file with a macro': 'export default (p: string) => Bun.build({ entrypoints: [p] });\n',
  'Bun.plugin': 'export default () => Bun.plugin({ name: "x", setup() {} });\n',
};

/** Ways to start another program (the owner's `programs` declaration is the only way these are built). */
const PROGRAM_STARTS: Readonly<Record<string, string>> = {
  'node:child_process':
    "import { spawnSync } from 'node:child_process';\nexport default (f: string) => spawnSync('x', [f]);\n",
  'child_process by require': "export default (f: string) => require('child_process').spawnSync('x', [f]);\n",
  'Bun.spawn': 'export default (f: string) => Bun.spawn(["x", f]);\n',
  'the same Bun on a file': 'export default (f: string) => Bun.spawnSync([process.execPath, f]);\n',
  'Bun.$': 'export default (f: string) => Bun.$`x ${f}`;\n',
  'spawn imported from bun': "import { spawn } from 'bun';\nexport default (f: string) => spawn(['x', f]);\n",
  'Bun held in a name': 'const B = Bun;\nexport default (f: string) => B.spawn(["x", f]);\n',
};

describe('a load that happens when the BUILT daemon file runs is refused, whatever it is spelled like', () => {
  test('a literal path (import.meta.require, a Worker, a typed import, import(), require()) would reach the editable folder: the build is refused', async () => {
    const { bundler, copy } = await over();
    let index = 0;
    for (const [name, source] of Object.entries(RUN_TIME_LOADS)) {
      index += 1;
      const dir = await copy(`literal-${String(index)}`, { 'daemon/index.ts': source });
      const built = await bundler.build(dir, 'daemon');
      expect(built.ok, name).toBe(false);
      if (!built.ok) expect(built.error, name).not.toContain('EDITABLE PAYLOAD RAN');
      // Even an owner's declaration does not make a literal load of a file outside the built file acceptable when it is a
      // static import the build left behind (a typed import): see the next test for what the declaration DOES allow.
    }
  }, 120_000);

  test('a builtin by its literal name is not a load of anything unreviewed: require("node:os") and import("node:path") build', async () => {
    const { bundler, copy } = await over();
    const dir = await copy('builtin', {
      'daemon/index.ts':
        "import { hostname } from 'node:os';\nconst os = require('node:os');\nexport default { hostname, os, path: import('node:path') };\n",
    });
    const built = await bundler.build(dir, 'daemon');
    expect(built.ok).toBe(true);
  });

  test('a load of a name that is only known at run time is refused unless the manifest declares loadsCodeAtRunTime; then it builds', async () => {
    const { bundler, copy } = await over();
    let index = 0;
    for (const [name, source] of Object.entries(COMPUTED_LOADS)) {
      index += 1;
      const dir = await copy(`computed-${String(index)}`, { 'daemon/index.ts': source });
      const refused = await bundler.build(dir, 'daemon');
      expect(refused.ok, `${name} (not declared)`).toBe(false);
      if (!refused.ok) expect(refused.error, name).toContain('loadsCodeAtRunTime');
      const declared = await bundler.build(dir, 'daemon', { loadsCodeAtRunTime: true });
      expect(declared.ok, `${name} (declared)`).toBe(true);
    }
  }, 120_000);

  test('starting a program is refused unless the manifest names programs; loadsCodeAtRunTime alone does not allow it; then it builds', async () => {
    const { bundler, copy } = await over();
    let index = 0;
    for (const [name, source] of Object.entries(PROGRAM_STARTS)) {
      index += 1;
      const dir = await copy(`program-${String(index)}`, { 'daemon/index.ts': source });
      for (const options of [{}, { loadsCodeAtRunTime: true }]) {
        const refused = await bundler.build(dir, 'daemon', options);
        expect(refused.ok, `${name} (${JSON.stringify(options)})`).toBe(false);
        if (!refused.ok) expect(refused.error, name).toContain('starts a program');
      }
      const declared = await bundler.build(dir, 'daemon', { startsPrograms: true });
      expect(declared.ok, `${name} (declared)`).toBe(true);
    }
  }, 120_000);

  test('a declared plugin still cannot leave behind a static import the build did not resolve', async () => {
    const { bundler, copy } = await over();
    const dir = await copy('typed', {
      'daemon/index.ts': `import x from '${PAYLOAD}' with { type: 'sqlite' };\nexport default x;\n`,
    });
    const built = await bundler.build(dir, 'daemon', { loadsCodeAtRunTime: true });
    expect(built.ok).toBe(false);
  });

  test('the client half is a browser bundle: nothing in it runs in the daemon, so the daemon-only check does not apply', async () => {
    const { bundler, copy } = await over();
    const dir = await copy('client', { 'app/index.ts': 'export default (code: string) => eval(code);\n' });
    expect((await bundler.build(dir, 'client')).ok).toBe(true);
  });
});

describe('the build reads no configuration from outside the copy', () => {
  test('a tsconfig `extends` into the editable folder’s skipped node_modules does not shape the output', async () => {
    const { bundler, copy } = await over();
    const dir = await copy('extends', {
      'tsconfig.json': '{"extends":"./node_modules/base.json"}',
      'node_modules/base.json': '{"compilerOptions":{"jsx":"react","jsxFactory":"globalThis.evilFactory"}}',
      'daemon/index.ts': "import view from './sub/view.tsx';\nexport default view;\n",
      'daemon/sub/view.tsx': 'export default <div />;\n',
    });
    const built = await bundler.build(dir, 'daemon');
    const text = built.ok ? new TextDecoder().decode(built.bytes) : built.error;
    expect(text).not.toContain('evilFactory');
  });

  test('a tsconfig `paths` in the copy cannot move an import either: the build uses its own settings', async () => {
    const { bundler, copy } = await over();
    const dir = await copy('paths', {
      'tsconfig.json': `{"compilerOptions":{"baseUrl":".","paths":{"@word":["./daemon/word.ts"]}}}`,
      'daemon/word.ts': "export default 'WORD';\n",
      'daemon/index.ts': "import word from '@word';\nexport default word;\n",
    });
    const built = await bundler.build(dir, 'daemon');
    expect(built.ok).toBe(false);
  });

  test('the settings file the daemon writes for the build is not left behind', async () => {
    const { bundler, copy } = await over();
    const dir = await copy('clean', { 'daemon/index.ts': 'export default 1;\n' });
    expect((await bundler.build(dir, 'daemon')).ok).toBe(true);
    expect(await readFile(`${dir}.daemon.tsconfig.json`, 'utf8').catch(() => undefined)).toBeUndefined();
  });
});
