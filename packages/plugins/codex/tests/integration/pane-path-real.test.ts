/**
 * The `sh` that pins a ferret's PATH, and the two `apply_patch` files it puts first, run for real (no Codex): what the launch
 * hands the program it execs, when it hands nothing, and how a shim calls a program that is a plain program, a nix-like script
 * or an npm-like script. The program a launch execs here is `printf`, which prints each word on its own line.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APPLY_PATCH_SHIMS,
  PANE_PATH_WORDS,
  applyPatchShim,
  panePathFolder,
  panePathLaunchPrefix,
  panePathLines,
  shimRefusal,
} from '../../daemon/lib/pane-path.ts';

/** What the daemon's atomic write does: a new file, then a rename over the name (a link at the name is replaced, not followed). */
const writeNew = (path: string, text: string): void => {
  writeFileSync(`${path}.new`, text, { mode: 0o755 });
  renameSync(`${path}.new`, path);
};

const PRINTF = Bun.which('printf') ?? '/usr/bin/printf';

describe('the PATH pin, run for real', () => {
  let root: string;
  const run = (home: string, path: string | undefined) => {
    const words = [...panePathLaunchPrefix(home), PRINTF, '%s\n', 'word'];
    const done = Bun.spawnSync(words, {
      env: path === undefined ? {} : { PATH: path },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return {
      code: done.exitCode,
      lines: done.stdout.toString().split('\n').filter(Boolean),
      err: done.stderr.toString(),
    };
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'fy-pane-path-'));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("a safe PATH becomes one -c pair: the shims' folder first, then the pane's PATH", () => {
    const home = join(root, 'safe');
    const pane = '/opt/own/bin:/usr/bin:/bin:/a b/c';
    const { code, lines } = run(home, pane);
    expect(code).toBe(0);
    expect(lines).toEqual(['word', '-c', `shell_environment_policy.set.PATH='${panePathFolder(home)}:${pane}'`]);
  });

  for (const [name, path] of [
    ['an empty PATH', ''],
    ['a PATH with a quote', "/usr/bin:/it's/bin"],
    ['a PATH with a backslash', '/usr/bin:/a\\b'],
    ['a PATH with a line break', '/usr/bin:/a\nb'],
    ['a PATH with a byte that is not printable ASCII', '/usr/bin:/café'],
    ['a PATH with a tab', '/usr/bin:/a\tb'],
  ] as const)
    test(`${name} pins nothing, the program runs with its own words only, and the pane says so`, () => {
      const { code, lines, err } = run(join(root, 'refused'), path);
      expect(code).toBe(0);
      expect(lines).toEqual(['word']);
      expect(err).toContain('PATH was not pinned');
    });

  test('the protocol pane lines leave the same value in fy_pp, and the same words come out of it', () => {
    const home = join(root, 'protocol');
    const lines = panePathLines(`'${panePathFolder(home)}'`);
    const done = Bun.spawnSync(['sh', '-c', [...lines, `${PRINTF} '%s\\n' x ${PANE_PATH_WORDS} y`].join('\n')], {
      env: { PATH: '/usr/bin:/bin' },
      stdout: 'pipe',
    });
    expect(done.stdout.toString().split('\n').filter(Boolean)).toEqual([
      'x',
      '-c',
      `shell_environment_policy.set.PATH='${panePathFolder(home)}:/usr/bin:/bin'`,
      'y',
    ]);
  });

  test('a folder or a program that cannot sit in a PATH value or a shim is refused with a sentence', () => {
    expect(shimRefusal('/home/f1/fy-path', '/opt/bin/codex')).toBeUndefined();
    expect(shimRefusal('/home/f:1/fy-path', '/opt/bin/codex')).toContain('folder');
    expect(shimRefusal('relative/fy-path', '/opt/bin/codex')).toContain('folder');
    expect(shimRefusal('/home/f1/fy-path', "/opt/it's/codex")).toBeUndefined();
    expect(shimRefusal('/home/f/café/fy-path', '/opt/bin/codex')).toContain('folder');
    expect(shimRefusal('/home/f1/fy-path', 'codex')).toContain('Codex program');
  });
});

describe('the apply_patch shims, through a plain program, a nix-like script and an npm-like script', () => {
  let root: string;
  /** What the stand-in Codex prints for each way of calling it: each word between brackets, then its exit code is the shim's. */
  const recorder = (path: string, exitWith = 0): string => {
    writeFileSync(
      path,
      [
        '#!/bin/sh',
        'for w in "$@"; do printf "[%s]" "$w"; done; echo',
        exitWith === 0 ? 'exit 0' : `echo "bad patch" >&2; exit ${exitWith}`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    return path;
  };
  const programs: Record<string, (plain: string) => string> = {
    'a plain program': plain => plain,
    'a nix-like script': plain => {
      const wrapper = `${plain}.nix`;
      writeFileSync(wrapper, `#!/bin/sh -e\nexport SOME_WRAPPER_VAR=1\nexec '${plain}' "$@"\n`, { mode: 0o755 });
      return wrapper;
    },
    'an npm-like script': plain => {
      const wrapper = `${plain}.npm`;
      writeFileSync(wrapper, `#!/usr/bin/env sh\n# the launcher's own checks\nexec '${plain}' "$@"\n`, { mode: 0o755 });
      return wrapper;
    },
  };

  const shimFor = (program: string): string => {
    const file = `${program}.apply_patch`;
    writeFileSync(file, applyPatchShim(program));
    chmodSync(file, 0o755);
    return file;
  };
  const call = (shim: string, args: string[], stdin?: string) => {
    const done = Bun.spawnSync([shim, ...args], {
      stdin: stdin === undefined ? 'ignore' : new TextEncoder().encode(stdin),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: done.exitCode, out: done.stdout.toString(), err: done.stderr.toString() };
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'fy-shim-'));
    mkdirSync(join(root, 'bin'));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test('the shims are named for what a command types', () => {
    expect([...APPLY_PATCH_SHIMS]).toEqual(['apply_patch', 'applypatch']);
  });

  for (const [what, wrap] of Object.entries(programs)) {
    const plain = (): string => recorder(join(root, 'bin', `codex-${what.replaceAll(' ', '-')}`));

    test(`${what}: a patch as the argument reaches Codex's hidden argument whole`, () => {
      const program = wrap(plain());
      const patch = '*** Begin Patch\n*** Update File: a b.txt\n@@\n-it\'s "x" $HOME `y`\n+z\n*** End Patch\n';
      const { code, out } = call(shimFor(program), [patch]);
      expect(code).toBe(0);
      expect(out).toBe(`[--codex-run-as-apply-patch][${patch}]\n`);
    });

    test(`${what}: a patch on standard input (a heredoc) keeps its last newline, and no argument is needed`, () => {
      const program = wrap(plain());
      const patch = '*** Begin Patch\n*** Update File: a.txt\n@@\n-a\n+b\n*** End Patch\n';
      const { code, out } = call(shimFor(program), [], patch);
      expect(code).toBe(0);
      expect(out).toBe(`[--codex-run-as-apply-patch][${patch}]\n`);
    });

    test(`${what}: Codex's own exit code and error text come back untouched`, () => {
      const program = wrap(recorder(join(root, 'bin', `bad-${what.replaceAll(' ', '-')}`), 7));
      const { code, err } = call(shimFor(program), ['nonsense']);
      expect(code).toBe(7);
      expect(err).toContain('bad patch');
    });
  }

  test('no patch, or two arguments, ends 2 as Codex does; a program path with a quote still runs', () => {
    const program = recorder(join(root, 'bin', "codex-it's"));
    const shim = shimFor(program);
    expect(call(shim, [], '').code).toBe(2);
    expect(call(shim, ['']).code).toBe(2);
    const two = call(shim, ['a', 'b']);
    expect(two.code).toBe(2);
    expect(two.err).toContain('one patch at a time');
    expect(call(shim, ['p']).out).toBe('[--codex-run-as-apply-patch][p]\n');
  });

  test('a shim is written new, never through an old link to the Codex program', () => {
    const program = recorder(join(root, 'bin', 'codex-link'));
    const folder = join(root, 'old-home');
    mkdirSync(folder);
    const shim = join(folder, 'apply_patch');
    symlinkSync(program, shim);
    writeNew(shim, applyPatchShim(program));
    expect(lstatSync(shim).isSymbolicLink()).toBe(false);
    expect(readFileSync(program, 'utf8')).toContain('printf');
    expect(readFileSync(shim, 'utf8')).toContain('--codex-run-as-apply-patch');
  });

  test('a patch larger than one command argument can hold is refused with a sentence, never cut', () => {
    const program = recorder(join(root, 'bin', 'codex-big'));
    const big = `${'x'.repeat(140_000)}\n`;
    const { code, err, out } = call(shimFor(program), [], big);
    expect(code).toBe(1);
    expect(err).toContain('this patch is longer than 128 KiB, send it in smaller parts');
    expect(out).toBe('');
  });
});
