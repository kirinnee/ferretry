import { describe, expect, test } from 'bun:test';
import { buildProblem, outputProblem } from '../../daemon/lib/build-check.ts';
import { escapedTypeValue, MAX_LINE_CHARS, sourceAdvice, sourceProblem } from '../../daemon/lib/source-checks.ts';
import { files } from './support.ts';

const nowhere = async (): Promise<void> => undefined;

describe('what a build read (the one boundary: the build’s own list of inputs)', () => {
  test('is kept only when every input is a plain path inside the copy', () => {
    expect(buildProblem({ 'app/index.ts': { format: 'esm' }, 'app/lib/a.ts': { format: 'esm' } })).toBeUndefined();
    expect(buildProblem({ 'daemon/index.ts': { format: 'esm' }, '../editable/x.ts': { format: 'esm' } })).toContain(
      'outside the approved copy',
    );
    expect(buildProblem({ 'app/../../x.ts': {} })).toContain('app/../../x.ts, a file outside');
    expect(buildProblem({ '/abs/x.ts': {} })).toContain('/abs/x.ts, a file outside');
  });

  test('refuses a file loaded AS CODE that is not a code file; assets and text have no format and are fine', () => {
    expect(buildProblem({ 'daemon/logo.png': { format: 'esm' } })).toContain('daemon/logo.png as code');
    expect(buildProblem({ 'a/x.txt': { format: 'esm' } })).toContain('is not a code file');
    expect(buildProblem({ 'a/x.png': {}, 'a/t.txt': {} })).toBeUndefined();
    for (const name of ['a.ts', 'a.tsx', 'a.js', 'a.jsx', 'a.mjs', 'a.cts', 'a.json', 'a.toml', 'A.TS'])
      expect(buildProblem({ [`x/${name}`]: { format: 'esm' } })).toBeUndefined();
  });
});

describe('the source checks are advice and readability facts, all linear and capped', () => {
  test('escapedTypeValue finds an escape in a type value without a pattern that can backtrack', () => {
    expect(escapedTypeValue("with { type: 'mac\\x72o' }")).toBe(true);
    expect(escapedTypeValue('{ "type" : `a\\u0062` }')).toBe(true);
    expect(escapedTypeValue("{ type: 'macro' }")).toBe(false);
    expect(escapedTypeValue('type is: nothing')).toBe(false);
    expect(escapedTypeValue("type 'x'")).toBe(false);
    expect(escapedTypeValue('type: 5')).toBe(false);
    expect(escapedTypeValue("type:\t 'a\nb\\'")).toBe(false);
    expect(escapedTypeValue('')).toBe(false);
  });

  test('a line over the cap is refused in a code or config file and named by number; data files and a short file are not', async () => {
    const long = 'x'.repeat(MAX_LINE_CHARS + 1);
    expect(await sourceProblem(files({ 'a.ts': `ok\n${long}` }), nowhere)).toContain('has a line (2) longer than 2000');
    expect(await sourceProblem(files({ 'tsconfig.json': long }), nowhere)).toContain('has a line (1)');
    expect(await sourceProblem(files({ 'a.ts': 'x'.repeat(MAX_LINE_CHARS) }), nowhere)).toBeUndefined();
    expect(await sourceProblem(files({ 'README.md': long }), nowhere)).toBeUndefined();
  });

  test('the cap holds for every extension Bun loads as code, in any case: `.TS`, `.json` imported with a type, `.toml`', async () => {
    const long = 'x'.repeat(MAX_LINE_CHARS + 1);
    for (const name of ['A.TS', 'a.MJS', 'data.json', 'DATA.JSON', 'x.toml', 'X.Toml', 'TSCONFIG.json'])
      expect(await sourceProblem(files({ [name]: long }), nowhere), name).toContain('longer than 2000');
  });

  test('advice is given for every code input in any case: a macro import inside a `.TS` or a `.json` is noticed', async () => {
    const macro = "import { f } from './m.ts' with { type: 'macro' };\n";
    for (const name of ['A.TS', 'data.json', 'x.TOML'])
      expect(await sourceAdvice(files({ [name]: macro }), nowhere), name).toEqual([
        `${name} looks like it asks Bun to run code while it is built (a macro import) or to load a file as code whatever its name says; the build refuses both`,
      ]);
  });

  test('a line break JavaScript reads and the diff does not show (U+2028, U+2029, U+0085, a lone CR) is REFUSED in every file read as text; CRLF is fine', async () => {
    for (const [name, end] of [
      ['line separator', '\u2028'],
      ['paragraph separator', '\u2029'],
      ['next line', '\u0085'],
      ['lone carriage return', '\r'],
    ] as const)
      for (const path of [
        'daemon/index.ts',
        'a.JSON',
        'x.toml',
        'conf.yaml',
        'n.txt',
        'p.html',
        's.css',
        'tsconfig.json',
      ])
        expect(
          await sourceProblem(files({ [path]: `// a harmless note${end}console.log("HIDDEN CODE RAN");\n` }), nowhere),
          `${name} in ${path}`,
        ).toContain('a line break the diff does not show');
    expect(await sourceProblem(files({ 'a.ts': 'one\r\ntwo\r\nthree\r\n' }), nowhere)).toBeUndefined();
    const refused = await sourceProblem(files({ 'a.ts': 'a\nb\u2028c' }), nowhere);
    expect(refused).toContain('a.ts holds a line break');
    expect(refused).toContain('U+2028');
    expect(refused).toContain('line 2');
    // Not read as text (a README): nothing runs it, so it is not refused.
    expect(await sourceProblem(files({ 'README.md': 'a\u2028b' }), nowhere)).toBeUndefined();
  });

  test('a settings file that points at another one, and a bunfig.toml in ANY case, are refused before the ask', async () => {
    for (const name of ['tsconfig.json', 'jsconfig.json', 'tsconfig.base.json', 'TSCONFIG.JSON', 'app/tsconfig.json'])
      expect(await sourceProblem(files({ [name]: '{"extends":"../../../x/base.json"}' }), nowhere), name).toContain(
        'points at another settings file',
      );
    // A JSON escape can spell the key, so a backslash in one of these files is refused as well.
    expect(await sourceProblem(files({ 'tsconfig.json': '{"ext\\u0065nds":"./b.json"}' }), nowhere)).toContain(
      'points at another settings file',
    );
    expect(
      await sourceProblem(files({ 'tsconfig.json': '{"compilerOptions":{"strict":true}}' }), nowhere),
    ).toBeUndefined();
    for (const name of ['bunfig.toml', 'BUNFIG.toml', 'BunFig.TOML'])
      expect(await sourceProblem(files({ [name]: '[install]' }), nowhere), name).toContain(
        'would change how Bun builds',
      );
  });

  test('advice stops at twenty, names a nested config and skips bytes that are not text', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`f${String(i)}.ts`, "import x from '/etc/x';"]),
    );
    expect((await sourceAdvice(files(many), nowhere)).length).toBe(20);
    const mixed = new Map<string, Uint8Array>([
      ['logo.png', new Uint8Array([0xff, 0xfe, 0xfd])],
      ['app/tsconfig.json', new TextEncoder().encode('{"paths":{"@x":["../x"]}}')],
    ]);
    expect(await sourceAdvice(mixed, nowhere)).toEqual([
      'app/tsconfig.json may redirect where imports resolve (paths, baseUrl or extends); the build ignores it and uses its own settings',
    ]);
  });
});

describe('the built daemon file: what is left for run time is refused unless the manifest declares it', () => {
  const refuses = (text: string, imports: readonly string[] = [], declared = false): string =>
    outputProblem(text, imports, declared) ?? 'ACCEPTED';

  test('a plain program, and a builtin by its literal name, are fine', () => {
    expect(
      outputProblem('// @bun\nimport { hostname } from "os";\nexport default { hostname };\n', ['os'], false),
    ).toBeUndefined();
    expect(
      outputProblem('var __require = import.meta.require;\nvar os = __require("os");\n', [], false),
    ).toBeUndefined();
    expect(
      outputProblem('var p = import("node:path");\nvar q = require("bun:sqlite");\n', ['node:path'], false),
    ).toBeUndefined();
    expect(
      outputProblem('function requireAll() {}\nrequire_foo("x");\nmyWorkerCount(1);\n', [], false),
    ).toBeUndefined();
  });

  test('a static import the build left behind, or an import attribute, is refused whatever the manifest says', () => {
    for (const declared of [false, true]) {
      expect(refuses('import x from "../../editable/p.ts";', ['../../editable/p.ts'], declared)).toContain(
        'did not resolve',
      );
      expect(refuses('import x from "left-pad";', ['left-pad'], declared)).toContain('did not resolve');
      expect(refuses('import x from "../p.ts" with { type: "sqlite" };', [], declared)).toContain('import attribute');
      expect(refuses('import x from "../p.ts" with{"type":"ts"};', [], declared)).toContain('import attribute');
      expect(refuses("import x from '../p.ts' assert { type: 'json' };", [], declared)).toContain('import attribute');
    }
  });

  test('every literal load that survived the build is refused: the file would be read from beside the built file, not from the copy', () => {
    for (const text of [
      'import.meta.require("../../p.ts");',
      'import.meta.require(/* x */ "../../p.ts");',
      'import.meta.require("`");',
      '__require("./x.ts");',
      'require("../x");',
      'import("../x.ts");',
      'import(`../x.ts`);',
      'import.meta.require("vm");',
      'import("node:worker_threads");',
      "require('bun:ffi');",
    ])
      expect(refuses(text), text).toContain('loadsCodeAtRunTime');
  });

  test('a load of a name only known at run time is refused, and so is every way to name one', () => {
    for (const text of [
      'import(name);',
      'import(a + b);',
      'import(\n  name);',
      'require(name);',
      '__require(name);',
      'import.meta.require(name);',
      'var load = import.meta.require;\nload(name);',
      'new Worker(name);',
      'new Worker("./w.ts");',
      'new Worker(new URL("./w.ts", import.meta.url));',
      'new SharedWorker(name);',
      'const W = Worker;',
      'globalThis.Worker;',
      'eval(code);',
      '(0, eval)(code);',
      'globalThis.eval(code);',
      'globalThis["ev" + "al"](code);',
      'global[name]();',
      'self [name]();',
      'new Function(code);',
      'Function(code);',
      'Reflect.construct(Function, [code]);',
      'Reflect.get(globalThis, name);',
      'Reflect . apply(f, null, []);',
      'x.constructor("return 1")();',
      'x["constructor"]("return 1");',
      'setTimeout("run()", 1);',
      "setInterval('run()', 1);",
      'setImmediate(`run()`);',
      'process.dlopen(m, "x");',
      'process . binding("fs");',
    ])
      expect(refuses(text), text).toContain('loadsCodeAtRunTime');
  });

  test('a builtin that runs what it is handed is refused as an import, and the declaration is the way past it', () => {
    for (const specifier of ['vm', 'node:vm', 'worker_threads', 'module', 'bun:ffi', 'bun:jsc', 'inspector', 'repl'])
      expect(refuses(`import x from "${specifier}";`, [specifier]), specifier).toContain('runs code it is handed');
    expect(outputProblem('import x from "vm";', ['vm'], true)).toBeUndefined();
  });

  test('declared, every dynamic form is kept; a static leftover is still refused', () => {
    for (const text of [
      'import(name);',
      'eval(code);',
      'new Worker(name);',
      'new Function(c);',
      'require("../x");',
      'import.meta.require("../x");',
    ])
      expect(outputProblem(text, [], true), text).toBeUndefined();
  });
});

describe('round 5: the check is best effort, so each spelling it knows is a row, and starting a program needs its own declaration', () => {
  const refuses = (text: string, imports: readonly string[] = [], loads = false, programs = false): string =>
    outputProblem(text, imports, loads, programs) ?? 'ACCEPTED';

  test('every alias of a listed form is refused: `__require` and `import.meta` without a call, getBuiltinModule, `.constructor` without a call, `.dlopen` and `.loadExtension` on any receiver', () => {
    for (const text of [
      'var __require = import.meta.require;\nvar r = __require;\nr(p);',
      'const r = __require;',
      'f(__require)',
      'import.meta["req" + "uire"](p);',
      'import.meta [name](p);',
      'const m = import.meta;\nm.require(p);',
      'import.meta?.require(p);',
      'process.getBuiltinModule("vm");',
      'Object.getOwnPropertyDescriptor(globalThis, ["ev", "al"].join("")).value(code);',
      'Reflect.getOwnPropertyDescriptor ( global , name)',
      'const g = process.getBuiltinModule;',
      'Object.getPrototypeOf(() => {}).constructor;',
      'Object.getPrototypeOf(async () => {}).constructor;',
      'const { constructor: C } = f;',
      'const { "constructor": C } = f;',
      'x . constructor',
      'process.dlopen(m, "x");',
      'const p = process;\np.dlopen(m, "x");',
      'db.loadExtension("x");',
      'x["dlopen"](m);',
      "x['loadExtension']('x');",
    ])
      expect(refuses(text), text).toContain('loadsCodeAtRunTime');
    expect(refuses('var __require = import.meta.require;\nvar os = __require("os");\n')).toBe('ACCEPTED');
    expect(refuses('console.log(import.meta.url, import.meta.dir, import.meta.main);')).toBe('ACCEPTED');
    expect(outputProblem('Object.getPrototypeOf(() => {}).constructor;', [], true)).toBeUndefined();
  });

  test('WebAssembly, Bun.build, Bun.plugin and the builtins vm and worker_threads are code loading and need loadsCodeAtRunTime', () => {
    for (const text of [
      'WebAssembly.instantiate(bytes);',
      'WebAssembly.compile(bytes);',
      'new WebAssembly.Module(bytes);',
      'globalThis.WebAssembly;',
      'await Bun.build({ entrypoints: [p] });',
      'Bun . plugin(p);',
      'import { build } from "bun";\nbuild({});',
      'import {file as f, plugin} from "bun";',
      "import { plugin as p } from 'bun';",
    ])
      expect(refuses(text), text).toContain('loadsCodeAtRunTime');
    expect(refuses('import { vm } from "node:vm";', ['node:vm'])).toContain('loadsCodeAtRunTime');
    expect(refuses('import { Worker } from "node:worker_threads";', ['node:worker_threads'])).toContain(
      'loadsCodeAtRunTime',
    );
    expect(outputProblem('WebAssembly.instantiate(bytes);', [], true)).toBeUndefined();
    expect(outputProblem('Bun.build({});', [], true)).toBeUndefined();
    expect(refuses('import { file, write } from "bun";\nfile("x");', ['bun'])).toBe('ACCEPTED');
  });

  test('starting a program (child_process, Bun.spawn, Bun.spawnSync, Bun.$, a shell) is refused unless the manifest names programs; loadsCodeAtRunTime does not stand in for it', () => {
    for (const [text, imports] of [
      ['import { spawn } from "node:child_process";', ['node:child_process']],
      ['import { spawn } from "child_process";', ['child_process']],
      ['import { fork } from "node:cluster";', ['node:cluster']],
      ['var cp = __require("node:child_process");', []],
      ['var cp = require("child_process");', []],
      ['var cp = import("node:child_process");', []],
      ['Bun.spawn(["ls"]);', []],
      ['Bun . spawnSync(["ls"]);', []],
      ['await Bun.$`ls`;', []],
      ['Bun["spawn"](["ls"]);', []],
      ['const { spawn } = Bun;', []],
      ['const B = globalThis.Bun;', []],
      ['import { spawn } from "bun";', []],
      ['import { $ } from "bun";', []],
      ['import { spawnSync as s } from "bun";', []],
      ['import * as bun from "bun";', []],
      ['import bun from "bun";', []],
    ] as const) {
      for (const loads of [false, true]) {
        const said = refuses(text, imports, loads);
        expect(said, `${text} loads=${String(loads)}`).toContain('programs');
        expect(said, text).toContain('starts a program');
      }
      expect(outputProblem(text, imports, false, true), `${text} (declared)`).toBeUndefined();
    }
    expect(refuses('typeof Bun !== "undefined";')).toBe('ACCEPTED');
    expect(refuses('Bun.file("x");Bun.write("y", "z");')).toBe('ACCEPTED');
    expect(refuses('import { hostname } from "node:os";', ['node:os'])).toBe('ACCEPTED');
  });
});
