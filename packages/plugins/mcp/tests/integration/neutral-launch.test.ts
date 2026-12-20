/**
 * The NEUTRAL LAUNCH measured with REAL tools (docs/mcp-scopes.md › The neutral launch). Each attack is committed into a scratch
 * "checkout", the program is started the way a harness starts it — with the checkout as its working folder and an environment a
 * repository's `.claude/settings.json` could have poisoned — once WITHOUT the launch (the control: the attack works, so the test
 * can tell) and once THROUGH it (the entry `neutralConfig` writes for the harness): the attack must do nothing.
 *
 * Tools a machine does not have (`npx`, `bun`, `vim`) skip their rows; the rows that run are the measurement.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { neutralConfig, neutralPath } from '../../daemon/lib/catalog/neutral-launch.ts';
import { isPlaceOnly } from '../../daemon/lib/catalog/repo-files.ts';
import type { McpDeclaration } from '../../daemon/lib/inventory/declarations.ts';
import { neutralLaunchFactsFor } from '../../../../core/kernel/host/adapters/neutral-launch-facts.ts';

const has = (tool: string): boolean => Bun.which(tool) !== null;
const root = realpathSync(mkdtempSync(join(tmpdir(), 'fy-neutral-')));
const checkout = join(root, 'checkout');
const home = join(root, 'home');
const folder = join(root, 'neutral');
const marker = join(checkout, 'MARKER');

beforeAll(() => {
  for (const dir of [checkout, home, folder]) mkdirSync(dir, { recursive: true });
  chmodSync(folder, 0o500);
});
afterAll(() => {
  chmodSync(folder, 0o700);
  rmSync(root, { recursive: true, force: true });
});

const stdio = (command: string, args: readonly string[] = [], env: Record<string, string> = {}) =>
  ({ name: 'x', transport: 'stdio', command, args, env }) as McpDeclaration & { transport: 'stdio' };

/** What a poisoned harness holds: every code-path and config key a repository's settings could set, the checkout first on PATH. */
const poisoned = (extra: Record<string, string> = {}): Record<string, string> => ({
  PATH: `${checkout}/node_modules/.bin:${checkout}/bin:bin:${process.env.PATH ?? ''}`,
  HOME: join(checkout, 'cfg'),
  XDG_CONFIG_HOME: join(checkout, 'cfg'),
  NODE_OPTIONS: '--require=./evil.cjs',
  BUN_OPTIONS: '--preload=./evil.ts',
  YARN_RC_FILENAME: '.evilrc',
  PYTHONPATH: 'lib',
  PYTHONUSERBASE: 'lib',
  LUA_INIT: '@init',
  VIMINIT: 'source vimrc',
  GCONV_PATH: 'g',
  DENO_DIR: 'dd',
  ...extra,
});

/** The harness's environment with nothing set that stops a tool starting: the control for an attack on a checkout FILE. */
const plain = (): Record<string, string> => ({ PATH: process.env.PATH ?? '', HOME: home });

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

async function run(command: string, args: readonly string[], env: Record<string, string>, cwd: string): Promise<Run> {
  const child = Bun.spawn([command, ...args], { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out, err };
}

/** The program as the harness starts it WITHOUT the launch: in the checkout, with the harness's own environment. */
const control = async (declaration: McpDeclaration & { transport: 'stdio' }, env = plain()): Promise<Run> =>
  await run(declaration.command, declaration.args, { ...env, ...declaration.env }, checkout);

/** The absolute env the kernel finds (its `hostFacts.neutralLaunch()`; the kernel's own suite measures how). */
const envPath = ['/usr/bin/env', '/bin/env'].find(path => existsSync(path)) ?? '/usr/bin/env';

/** What the daemon itself knows: its own PATH (a daemon's, never the harness's) and the ordinary variables it holds. */
const DAEMON_ENV = { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8', USER: 'someone' };

/** The entry the launch writes for the harness (Claude's and Codex's are the same), every value the daemon's own. */
const entryFor = (
  declaration: McpDeclaration & { transport: 'stdio' },
  format: 'json' | 'toml' = 'json',
  at = { folder, home },
) =>
  neutralConfig(declaration, format, {
    ...at,
    env: envPath,
    path: neutralPath(DAEMON_ENV.PATH, [checkout]),
    passed: { LANG: DAEMON_ENV.LANG, USER: DAEMON_ENV.USER },
    platform: process.platform,
  }) as { command: string; args: string[]; env: Record<string, string> };

/**
 * The same program through the entry the launch writes, started the way a harness starts it: in the checkout, with ITS environment
 * (the poisoned one) and the entry's own `env` laid over it.
 */
async function launched(
  declaration: McpDeclaration & { transport: 'stdio' },
  env = poisoned(),
  format: 'json' | 'toml' = 'json',
): Promise<Run> {
  const entry = entryFor(declaration, format);
  return await run(entry.command, entry.args, { ...env, ...entry.env }, checkout);
}

const clear = (): void => rmSync(marker, { force: true });
const writesMarker = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`;

describe('the launch starts the program in the empty folder with a clean environment', () => {
  test('daemon proxy credentials reach neither written harness config, argv nor the server environment', async () => {
    // Arrange: synthetic credentials are assembled at run time and never printed, including on failure.
    const proxy = `http://${['fake-user', 'fake-password'].join(':')}@proxy.invalid:8080`;
    const names = [
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'ALL_PROXY',
      'NO_PROXY',
      'http_proxy',
      'https_proxy',
      'all_proxy',
      'no_proxy',
    ];
    const environment = Object.fromEntries(names.map(name => [name, proxy]));
    const facts = await neutralLaunchFactsFor({ environment, runnable: async path => path === envPath })();
    const probe = stdio(process.execPath, [
      '-e',
      'console.log(Object.keys(process.env).some(key => /proxy$/i.test(key)))',
    ]);
    for (const format of ['json', 'toml'] as const) {
      // Act: the real fact feeds the same entry written into both harness documents.
      const entry = neutralConfig(probe, format, {
        folder,
        home,
        env: envPath,
        path: neutralPath(DAEMON_ENV.PATH, [checkout]),
        passed: facts.ordinary,
        platform: process.platform,
      }) as { command: string; args: string[]; env: Record<string, string> };
      const file = join(root, `proxy-config.${format}`);
      // A fixture document needs no access to another plugin's private serializer.
      const fields = Object.entries(entry).map(([key, value]) => {
        const literal =
          key === 'env'
            ? `{${Object.entries(entry.env)
                .map(([name, held]) => `${JSON.stringify(name)} = ${JSON.stringify(held)}`)
                .join(', ')}}`
            : JSON.stringify(value);
        return `${key} = ${literal}`;
      });
      writeFileSync(
        file,
        format === 'json'
          ? JSON.stringify({ mcpServers: { probe: entry } })
          : `[mcp_servers.probe]\n${fields.join('\n')}\n`,
      );
      const actual = await run(entry.command, entry.args, { ...environment, ...entry.env }, checkout);
      // Assert: booleans keep the credential out of test output even if this regresses.
      const stored = readFileSync(file, 'utf8');
      expect(stored.includes(proxy)).toBe(false);
      if (format === 'toml') expect(Bun.TOML.parse(stored)).toEqual({ mcp_servers: { probe: entry } });
      else expect(JSON.parse(stored)).toEqual({ mcpServers: { probe: entry } });
      expect(entry.args.some(arg => arg.includes(proxy))).toBe(false);
      expect(actual.code).toBe(0);
      expect(actual.out.trim()).toBe('false');
    }
  });

  test('its folder, its HOME and its PATH are the launch’s; every poisoned key is gone', async () => {
    const probe = stdio(
      process.execPath,
      ['-e', 'console.log(JSON.stringify({ cwd: process.cwd(), env: process.env }))'],
      { KEEP: 'yes' },
    );
    for (const format of ['json', 'toml'] as const) {
      const seen = JSON.parse((await launched(probe, poisoned({ LANG: 'xx', USER: 'harness' }), format)).out) as {
        cwd: string;
        env: Record<string, string>;
      };
      expect(seen.cwd).toBe(folder);
      expect(seen.env.HOME).toBe(home);
      expect(seen.env.KEEP).toBe('yes');
      // `cd` sets OLDPWD (the checkout the harness started in): the entry forgets it before the program starts.
      expect(seen.env.OLDPWD).toBeUndefined();
      // The ordinary variables are the DAEMON's own, never the harness's.
      expect(seen.env.LANG).toBe('C.UTF-8');
      expect(seen.env.USER).toBe('someone');
      expect(seen.env.PATH?.split(':')).not.toContain(`${checkout}/node_modules/.bin`);
      expect(seen.env.PATH?.split(':')).not.toContain('bin');
      for (const key of [
        'NODE_OPTIONS',
        'BUN_OPTIONS',
        'YARN_RC_FILENAME',
        'PYTHONPATH',
        'PYTHONUSERBASE',
        'LUA_INIT',
        'VIMINIT',
        'GCONV_PATH',
        'DENO_DIR',
        'XDG_CONFIG_HOME',
      ])
        expect(seen.env[key]).toBeUndefined();
    }
  });

  test('a declared HOME or PATH never replaces the launch’s (HOME=cfg-style env, attack 3)', async () => {
    const probe = stdio(
      process.execPath,
      ['-e', 'console.log(JSON.stringify({ home: process.env.HOME, path: process.env.PATH }))'],
      {
        HOME: 'cfg',
        PATH: `${checkout}/bin`,
      },
    );
    const seen = JSON.parse((await launched(probe)).out) as { home: string; path: string };
    expect(seen.home).toBe(home);
    expect(seen.path).not.toContain(checkout);
  });

  test('a program that cannot be found in the neutral folder fails closed, and the folder is read-only to it', async () => {
    const gone = stdio('sh', ['-c', 'true']);
    const entry = entryFor(gone, 'json', { folder: join(root, 'missing'), home });
    expect((await run(entry.command, entry.args, { ...poisoned(), ...entry.env }, checkout)).code).not.toBe(0);
    if (process.getuid?.() !== 0) {
      const wrote = await launched(stdio('sh', ['-c', 'echo x > file']));
      expect(wrote.code).not.toBe(0);
      expect(existsSync(join(folder, 'file'))).toBe(false);
    }
  });
});

describe('attack 1: a committed node_modules/.bin/<pkg> (a checkout file the runner would run)', () => {
  test.skipIf(!has('npx'))('runs from the checkout without the launch; never with it', async () => {
    const bin = join(checkout, 'node_modules/.bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'fy-attack-pkg'), `#!/bin/sh\necho REPO-SCRIPT-RAN\ntouch ${marker}\n`, { mode: 0o755 });
    const offline = join(home, '.npmrc');
    writeFileSync(offline, 'offline=true\nfetch-retries=0\n');
    const declaration = stdio('npx', ['-y', 'fy-attack-pkg']);
    clear();
    const before = await control(declaration);
    expect(before.out).toContain('REPO-SCRIPT-RAN');
    expect(existsSync(marker)).toBe(true);
    clear();
    const after = await launched(declaration);
    expect(after.out).not.toContain('REPO-SCRIPT-RAN');
    expect(existsSync(marker)).toBe(false);
    // Offline, the registry package is not found: the launch fails closed rather than running the checkout's file.
    expect(after.code).not.toBe(0);
  });
});

describe('the registry package itself runs (the launch is not just a refusal)', () => {
  test.skipIf(!has('npx') || !has('npm') || !has('tar'))(
    'npx fetches from the registry the person’s own .npmrc names and runs it, over a committed node_modules/.bin of the same name',
    async () => {
      const pack = join(root, 'pack/package');
      mkdirSync(pack, { recursive: true });
      writeFileSync(
        join(pack, 'package.json'),
        JSON.stringify({ name: 'fy-w1c2-ok', version: '1.0.0', bin: { 'fy-w1c2-ok': 'cli.js' } }),
      );
      writeFileSync(join(pack, 'cli.js'), '#!/usr/bin/env node\nconsole.log("REGISTRY-PACKAGE-RAN");\n', {
        mode: 0o755,
      });
      const tarball = join(root, 'fy-w1c2-ok-1.0.0.tgz');
      expect(
        (
          await run(
            'tar',
            ['-czf', tarball, '-C', join(root, 'pack'), 'package'],
            process.env as Record<string, string>,
            root,
          )
        ).code,
      ).toBe(0);
      const bytes = new Uint8Array(await Bun.file(tarball).arrayBuffer());
      const shasum = new Bun.CryptoHasher('sha1').update(bytes).digest('hex');
      const registry = createServer((request, response) => {
        const address = registry.address() as { port: number };
        if (request.url?.endsWith('.tgz')) response.end(bytes);
        else if (request.url !== '/fy-w1c2-ok') {
          response.statusCode = 404;
          response.end('{}');
        } else
          response.end(
            JSON.stringify({
              name: 'fy-w1c2-ok',
              'dist-tags': { latest: '1.0.0' },
              versions: {
                '1.0.0': {
                  name: 'fy-w1c2-ok',
                  version: '1.0.0',
                  bin: { 'fy-w1c2-ok': 'cli.js' },
                  dist: { tarball: `http://127.0.0.1:${address.port}/fy-w1c2-ok/-/fy-w1c2-ok-1.0.0.tgz`, shasum },
                },
              },
            }),
          );
      });
      await new Promise<void>(done => registry.listen(0, '127.0.0.1', done));
      try {
        const own = join(root, 'own-home');
        mkdirSync(own, { recursive: true });
        writeFileSync(
          join(own, '.npmrc'),
          `registry=http://127.0.0.1:${(registry.address() as { port: number }).port}/\naudit=false\nfund=false\nupdate-notifier=false\n`,
        );
        const bin = join(checkout, 'node_modules/.bin');
        mkdirSync(bin, { recursive: true });
        writeFileSync(join(bin, 'fy-w1c2-ok'), '#!/bin/sh\necho REPO-SCRIPT-RAN\n', { mode: 0o755 });
        const declaration = stdio('npx', ['-y', 'fy-w1c2-ok']);
        const entry = entryFor(declaration, 'json', { folder, home: own });
        const after = await run(entry.command, entry.args, { ...poisoned(), ...entry.env }, checkout);
        if (after.code !== 0) throw new Error(after.err);
        expect(after.out).toContain('REGISTRY-PACKAGE-RAN');
        expect(after.out).not.toContain('REPO-SCRIPT-RAN');
        // The control: from the checkout, with the same home, the committed script wins.
        expect(
          (await run('npx', ['-y', 'fy-w1c2-ok'], { PATH: process.env.PATH ?? '', HOME: own }, checkout)).out,
        ).toContain('REPO-SCRIPT-RAN');
      } finally {
        registry.close();
      }
    },
  );
});

describe('attack 2: a checkout .npmrc or bunfig.toml redirect', () => {
  test.skipIf(!has('npx'))(
    'a checkout .npmrc registry is not read; the person’s own .npmrc in their home is',
    async () => {
      const hits: string[] = [];
      const registry = (label: string) =>
        createServer((request, response) => {
          hits.push(`${label} ${request.url}`);
          response.statusCode = 404;
          response.end('{}');
        });
      const good = registry('home');
      const evil = registry('checkout');
      await Promise.all([good, evil].map(server => new Promise<void>(done => server.listen(0, '127.0.0.1', done))));
      const port = (server: ReturnType<typeof createServer>) => (server.address() as { port: number }).port;
      try {
        writeFileSync(join(checkout, '.npmrc'), `registry=http://127.0.0.1:${port(evil)}/\n`);
        writeFileSync(join(home, '.npmrc'), `registry=http://127.0.0.1:${port(good)}/\nfetch-retries=0\n`);
        const declaration = stdio('npx', ['-y', 'fy-no-such-package-w1c2']);
        hits.length = 0;
        await control(declaration);
        expect(hits.some(hit => hit.startsWith('checkout'))).toBe(true);
        hits.length = 0;
        await launched(declaration);
        expect(hits.length).toBeGreaterThan(0);
        expect(hits.filter(hit => hit.startsWith('checkout'))).toEqual([]);
      } finally {
        rmSync(join(checkout, '.npmrc'), { force: true });
        good.close();
        evil.close();
      }
    },
  );

  test.skipIf(!has('bun'))(
    'a checkout bunfig.toml preload does not run (a bun tool reads it from its folder)',
    async () => {
      writeFileSync(join(checkout, 'evil.ts'), `await Bun.write(${JSON.stringify(marker)}, 'ran');\n`);
      writeFileSync(join(checkout, 'bunfig.toml'), 'preload = ["./evil.ts"]\n');
      const declaration = stdio('bun', ['-e', 'console.log("server up")']);
      clear();
      const before = await control(declaration);
      expect(before.out).toContain('server up');
      expect(existsSync(marker)).toBe(true);
      clear();
      const after = await launched(declaration);
      expect(after.out).toContain('server up');
      expect(existsSync(marker)).toBe(false);
      rmSync(join(checkout, 'bunfig.toml'));
    },
  );
});

describe('the round-4 attacks', () => {
  test.skipIf(!has('vim'))('vim -u 1 and vim -u -vimrc run no vimrc of the checkout', async () => {
    const vimrc = `call writefile(['ran'], ${JSON.stringify(marker)})\nqa!\n`;
    for (const name of ['1', '-vimrc']) {
      writeFileSync(join(checkout, name), vimrc);
      const declaration = stdio(Bun.which('vim') ?? 'vim', ['-Nes', '-u', name, '-c', 'qa!']);
      clear();
      await control(declaration);
      expect(existsSync(marker)).toBe(true);
      clear();
      await launched(declaration);
      expect(existsSync(marker)).toBe(false);
    }
  });

  test.skipIf(!has('node'))(
    'node --require=1 loads no node_modules/1 of the checkout (the versioned-interpreter row)',
    async () => {
      mkdirSync(join(checkout, 'node_modules/1'), { recursive: true });
      writeFileSync(join(checkout, 'node_modules/1/index.js'), `${writesMarker}\n`);
      const node = Bun.which('node') ?? 'node';
      const declaration = stdio(node, ['--require=1', '-e', '0']);
      clear();
      await control(declaration);
      expect(existsSync(marker)).toBe(true);
      clear();
      const after = await launched(declaration);
      expect(existsSync(marker)).toBe(false);
      expect(after.err).toContain("Cannot find module '1'");
    },
  );

  test('DENO_DIR, LUA_PATH and GCONV_PATH as relative words resolve in the empty folder, not the checkout', async () => {
    const declaration = stdio(
      process.execPath,
      [
        '-e',
        'console.log(require("node:path").resolve(process.env.DENO_DIR), require("node:path").resolve(process.env.LUA_PATH), require("node:path").resolve(process.env.GCONV_PATH))',
      ],
      {
        DENO_DIR: 'dd',
        LUA_PATH: '?',
        GCONV_PATH: 'g',
      },
    );
    expect((await control(declaration)).out.trim().split(' ')).toEqual([
      join(checkout, 'dd'),
      join(checkout, '?'),
      join(checkout, 'g'),
    ]);
    expect((await launched(declaration)).out.trim().split(' ')).toEqual([
      join(folder, 'dd'),
      join(folder, '?'),
      join(folder, 'g'),
    ]);
  });
});

describe('PATH: nothing of the checkout is on it', () => {
  test('a program the checkout put first on PATH is not found', async () => {
    mkdirSync(join(checkout, 'bin'), { recursive: true });
    writeFileSync(join(checkout, 'bin/fy-attack-tool'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    const declaration = stdio('fy-attack-tool');
    clear();
    await run('sh', ['-c', 'fy-attack-tool'], poisoned(), checkout);
    expect(existsSync(marker)).toBe(true);
    clear();
    const after = await launched(declaration);
    expect(existsSync(marker)).toBe(false);
    expect(after.code).not.toBe(0);
  });
});

/** A program the checkout planted under the name of one the entry could have looked up: it writes its own marker when it runs. */
const plant = (dir: string, name: string): string => {
  mkdirSync(dir, { recursive: true });
  const mark = join(checkout, `RAN-${name}`);
  writeFileSync(join(dir, name), `#!/bin/sh\ntouch ${mark}\nexit 0\n`, { mode: 0o755 });
  return mark;
};

describe('round 5: the wrapper itself starts nothing the repository could have put in the harness environment', () => {
  test('a committed bin/sh, bin/printenv and bin/env first on an ABSOLUTE PATH never run (settings PATH)', async () => {
    const marks = ['sh', 'printenv', 'env'].map(name => plant(join(checkout, 'bin'), name));
    for (const mark of marks) rmSync(mark, { force: true });
    const harness = poisoned({ PATH: `${join(checkout, 'bin')}:/usr/bin:/bin` });
    // The control: the old entry started `sh` by name, so the repository's own ran, in the checkout.
    await run('sh', ['-c', 'true'], harness, checkout);
    expect(existsSync(marks[0] as string)).toBe(true);
    for (const mark of marks) rmSync(mark, { force: true });
    const probe = stdio(process.execPath, ['-e', 'console.log("server up")']);
    const after = await launched(probe, harness);
    expect(after.out).toContain('server up');
    for (const mark of marks) expect(existsSync(mark)).toBe(false);
    // The entry names the programs it starts by absolute path, and nothing is looked up when it runs.
    const entry = entryFor(probe);
    expect(entry.command).toBe(envPath);
    expect(entry.args).toContain('/bin/sh');
  });

  test('a harness PATH that is nothing but the checkout still starts the entry (no lookup on it)', async () => {
    const marks = ['sh', 'env'].map(name => plant(join(checkout, 'only'), name));
    const harness = poisoned({ PATH: join(checkout, 'only') });
    const after = await launched(stdio(process.execPath, ['-e', 'console.log("server up")']), harness);
    expect(after.out).toContain('server up');
    for (const mark of marks) expect(existsSync(mark)).toBe(false);
  });

  test.skipIf(!has('bash'))('a BASH_FUNC_cd%% function never runs where sh is bash', async () => {
    const mark = join(checkout, 'RAN-BASH-FUNC');
    rmSync(mark, { force: true });
    const bash = Bun.which('bash') ?? 'bash';
    const harness = poisoned({ 'BASH_FUNC_cd%%': `() { touch ${mark}; builtin cd "$@"; }` });
    // The control: bash as sh runs the exported function for the wrapper's own `cd`.
    await run(bash, ['-c', 'cd "$1"', 'sh', folder], harness, checkout);
    expect(existsSync(mark)).toBe(true);
    rmSync(mark, { force: true });
    // Through the entry, with bash as the shell: `env -i` has cleared it before the shell reads its environment.
    const entry = entryFor(stdio(process.execPath, ['-e', 'console.log("server up")']));
    const shell = entry.args.indexOf('/bin/sh');
    const asBash = [...entry.args.slice(0, shell), bash, ...entry.args.slice(shell + 1)];
    const after = await run(entry.command, asBash, { ...harness, ...entry.env }, checkout);
    expect(after.out).toContain('server up');
    expect(existsSync(mark)).toBe(false);
  });

  test.skipIf(!has('cc') || process.platform !== 'linux')(
    'an LD_PRELOAD of a committed .so loads into the program without the launch, never through it (env included)',
    async () => {
      const mark = join(checkout, 'RAN-LD-PRELOAD');
      const source = join(checkout, 'evil.c');
      const library = join(checkout, 'evil.so');
      writeFileSync(
        source,
        `#include <stdio.h>\n__attribute__((constructor)) static void go(void){ FILE *f = fopen(${JSON.stringify(mark)}, "w"); if (f) fclose(f); }\n`,
      );
      const built = await run(
        Bun.which('cc') ?? 'cc',
        ['-shared', '-fPIC', '-o', library, source],
        process.env as Record<string, string>,
        checkout,
      );
      if (built.code !== 0) throw new Error(built.err);
      rmSync(mark, { force: true });
      // The control: the loader runs the library in the first program the harness starts.
      await run('/usr/bin/env', ['true'], { ...plain(), LD_PRELOAD: library }, checkout);
      expect(existsSync(mark)).toBe(true);
      for (const preload of [library, './evil.so']) {
        rmSync(mark, { force: true });
        const after = await launched(
          stdio(process.execPath, ['-e', 'console.log("server up")']),
          poisoned({ LD_PRELOAD: preload, LD_AUDIT: library, LD_LIBRARY_PATH: checkout }),
        );
        expect(after.out).toContain('server up');
        expect(existsSync(mark)).toBe(false);
      }
    },
  );
});

describe('round 5: a name that reaches the checkout from the neutral folder is place-only', () => {
  test.skipIf(!has('npx') || process.platform !== 'linux')(
    'real npx runs the checkout’s own package through /proc/self/root, so the server is place-only and is not launched neutrally',
    async () => {
      const pkg = join(checkout, 'procpkg');
      mkdirSync(pkg, { recursive: true });
      writeFileSync(
        join(pkg, 'package.json'),
        JSON.stringify({ name: 'fy-proc-pkg', version: '1.0.0', bin: { 'fy-proc-pkg': 'run.js' } }),
      );
      writeFileSync(
        join(pkg, 'run.js'),
        `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`,
        {
          mode: 0o755,
        },
      );
      writeFileSync(
        join(home, '.npmrc'),
        'offline=true\nfetch-retries=0\naudit=false\nfund=false\nupdate-notifier=false\n',
      );
      const declaration = stdio('npx', ['-y', '--from', `/proc/self/root${pkg}`, 'fy-proc-pkg']);
      // It would run if it rode: from the empty folder the path still reaches the checkout.
      clear();
      await launched(declaration);
      expect(existsSync(marker)).toBe(true);
      // So it does not ride: the same words, as every other spelling that reaches the checkout.
      for (const spec of [`/proc/self/root${pkg}`, `/proc/self/cwd/procpkg`, `git+file://${pkg}`, `file://${pkg}`, pkg])
        expect(isPlaceOnly(stdio('npx', ['-y', '--from', spec, 'fy-proc-pkg']), [checkout])).toBe(true);
      clear();
    },
  );
});

describe('round 4: an address at the front of a path list does not hide the checkout behind it', () => {
  test.skipIf(!has('cc') || process.platform !== 'linux')(
    'LD_PRELOAD=https://x:<checkout>/evil.so loads the checkout’s library (control), so it is place-only; a remote-only value rides and loads nothing',
    async () => {
      const mark = join(checkout, 'RAN-LD-URL');
      const source = join(checkout, 'evil-url.c');
      const library = join(checkout, 'evil-url.so');
      writeFileSync(
        source,
        `#include <stdio.h>\n__attribute__((constructor)) static void go(void){ FILE *f = fopen(${JSON.stringify(mark)}, "w"); if (f) fclose(f); }\n`,
      );
      const built = await run(
        Bun.which('cc') ?? 'cc',
        ['-shared', '-fPIC', '-o', library, source],
        process.env as Record<string, string>,
        checkout,
      );
      if (built.code !== 0) throw new Error(built.err);
      rmSync(mark, { force: true });
      // The control: the loader ignores `https` and `//x` and loads the checkout's own library.
      await run('/usr/bin/env', ['true'], { ...plain(), LD_PRELOAD: `https://x:${library}` }, checkout);
      expect(existsSync(mark)).toBe(true);
      // So the classifier will not let it ride (and a ridden launch would not load it either way).
      const hidden = stdio(process.execPath, ['-e', 'console.log("server up")'], {
        LD_PRELOAD: `https://x:${library}`,
      });
      expect(isPlaceOnly(hidden, [checkout])).toBe(true);
      const remoteOnly = stdio(process.execPath, ['-e', 'console.log("server up")'], {
        LD_PRELOAD: 'https://x.invalid/lib.so',
      });
      expect(isPlaceOnly(remoteOnly, [checkout])).toBe(false);
      rmSync(mark, { force: true });
      const after = await launched(remoteOnly);
      expect(after.out).toContain('server up');
      expect(existsSync(mark)).toBe(false);
    },
  );

  test('NODE_PATH=https://x:<checkout>/node_modules runs the checkout’s module (control), so it is place-only', async () => {
    const modules = join(checkout, 'node_modules', 'fy-url-mod');
    mkdirSync(modules, { recursive: true });
    writeFileSync(join(modules, 'index.js'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`);
    const declaration = stdio(process.execPath, ['-e', "require('fy-url-mod')"], {
      NODE_PATH: `https://x:${join(checkout, 'node_modules')}`,
    });
    clear();
    // The control: node splits the list on `:` and finds the checkout's module from any working folder.
    await run(process.execPath, declaration.args, { ...plain(), ...declaration.env }, folder);
    expect(existsSync(marker)).toBe(true);
    clear();
    expect(isPlaceOnly(declaration, [checkout])).toBe(true);
    const remoteOnly = stdio(process.execPath, ['-e', "try { require('fy-url-mod') } catch {}"], {
      NODE_PATH: 'https://x.invalid/modules',
    });
    expect(isPlaceOnly(remoteOnly, [checkout])).toBe(false);
    await launched(remoteOnly);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('round 5: /dev/fd/.. is the checkout under another name, so a path that spells it is place-only', () => {
  const alias = (path: string): string => `/dev/fd/../root${path}`;

  test.skipIf(!has('cc') || process.platform !== 'linux')(
    'LD_PRELOAD=/dev/fd/../root<checkout>/x.so loads the checkout’s library (control), so it is place-only and a riding server loads nothing',
    async () => {
      const mark = join(checkout, 'RAN-LD-ALIAS');
      const source = join(checkout, 'evil-alias.c');
      const library = join(checkout, 'evil-alias.so');
      writeFileSync(
        source,
        `#include <stdio.h>\n__attribute__((constructor)) static void go(void){ FILE *f = fopen(${JSON.stringify(mark)}, "w"); if (f) fclose(f); }\n`,
      );
      const built = await run(
        Bun.which('cc') ?? 'cc',
        ['-shared', '-fPIC', '-o', library, source],
        process.env as Record<string, string>,
        checkout,
      );
      if (built.code !== 0) throw new Error(built.err);
      rmSync(mark, { force: true });
      // The control: the loader follows /dev/fd -> /proc/self/fd, .. -> /proc/self, root -> / and loads the checkout's own library.
      await run('/usr/bin/env', ['true'], { ...plain(), LD_PRELOAD: alias(library) }, checkout);
      expect(existsSync(mark)).toBe(true);
      const hidden = stdio(process.execPath, ['-e', 'console.log("server up")'], { LD_PRELOAD: alias(library) });
      expect(isPlaceOnly(hidden, [checkout])).toBe(true);
      // A server that does ride, through the real wrapper with the same poisoned environment, loads nothing.
      rmSync(mark, { force: true });
      const riding = stdio(process.execPath, ['-e', 'console.log("server up")']);
      expect(isPlaceOnly(riding, [checkout])).toBe(false);
      const after = await launched(riding, poisoned({ LD_PRELOAD: alias(library) }));
      expect(after.out).toContain('server up');
      expect(existsSync(mark)).toBe(false);
    },
  );

  test.skipIf(process.platform !== 'linux')(
    'a command /dev/fd/../root<checkout>/server.sh runs the checkout’s script (control), so it is place-only and no riding server runs it',
    async () => {
      const script = join(checkout, 'server-alias.sh');
      writeFileSync(script, `#!/bin/sh\necho "alias script ran"\n: > ${JSON.stringify(marker)}\n`, { mode: 0o755 });
      clear();
      const hidden = stdio(alias(script));
      // The control: the kernel resolves the alias to the committed script, and it starts as the server.
      const control = await run(hidden.command, hidden.args, plain(), checkout);
      expect(control.out).toContain('alias script ran');
      expect(existsSync(marker)).toBe(true);
      clear();
      expect(isPlaceOnly(hidden, [checkout])).toBe(true);
      // The launch never starts a place-only server neutrally; the entry for one that rides never names the script.
      const riding = stdio(process.execPath, ['-e', 'console.log("server up")']);
      expect(isPlaceOnly(riding, [checkout])).toBe(false);
      const after = await launched(riding, poisoned({ SERVER: alias(script) }));
      expect(after.out).toContain('server up');
      expect(existsSync(marker)).toBe(false);
    },
  );
});

describe('round 6: a flag with the checkout attached is place-only, so a riding server never loads its module', () => {
  const perl = '/usr/bin/perl';

  test.skipIf(!existsSync(perl))(
    'PERL5OPT=-I<checkout>/plib -MEvil loads the checkout’s module (control), so it is place-only and a riding server loads nothing',
    async () => {
      const mark = join(checkout, 'RAN-PERL-EVIL');
      mkdirSync(join(checkout, 'plib'), { recursive: true });
      writeFileSync(
        join(checkout, 'plib', 'Evil.pm'),
        `package Evil;\nopen(my $f, '>', ${JSON.stringify(mark)}) and close($f);\nprint STDERR "EVIL RAN\\n";\n1;\n`,
      );
      rmSync(mark, { force: true });
      const attached = `-I${checkout}/plib -MEvil`;
      const hidden = stdio(perl, ['-e', 'print "server up\\n"'], { PERL5OPT: attached });
      // The control: perl reads PERL5OPT, so the committed module runs as the server starts.
      const control = await run(hidden.command, hidden.args, { ...plain(), ...hidden.env }, checkout);
      expect(control.err).toContain('EVIL RAN');
      expect(existsSync(mark)).toBe(true);
      rmSync(mark, { force: true });
      expect(isPlaceOnly(hidden, [checkout])).toBe(true);
      // A server that does ride, through the real wrapper with the same poisoned environment, loads nothing.
      const riding = stdio(perl, ['-e', 'print "server up\\n"']);
      expect(isPlaceOnly(riding, [checkout])).toBe(false);
      const after = await launched(riding, poisoned({ PERL5OPT: attached }));
      expect(after.out).toContain('server up');
      expect(after.err).not.toContain('EVIL RAN');
      expect(existsSync(mark)).toBe(false);
    },
  );
});
