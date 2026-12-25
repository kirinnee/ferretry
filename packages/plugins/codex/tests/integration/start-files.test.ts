/**
 * Our start files in REAL shells, no Codex: what each file does in front of a person's own start files, and what a
 * damaged or missing file of ours does to a command. Every row compares with plain (the same shell with no file of ours), in made-up
 * homes. The outer shell Codex starts for a snapshot is imitated by its marker text (`__CODEX_SNAPSHOT_`); the real one is the SIT.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { START_FILE_NAMES, startFilePrefix, startFiles } from '../../daemon/lib/start-files.ts';

const root = mkdtempSync(join(tmpdir(), 'fy-start-files-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const q = (v: string): string => `'${v.split("'").join(`'\\''`)}'`;

type Shell = 'bash' | 'zsh';
const programs: Record<Shell, string | null> = { bash: Bun.which('bash'), zsh: Bun.which('zsh') };
const shells = (['bash', 'zsh'] as const).filter(shell => programs[shell] !== null);
/** The command every row runs: it shows what it found, an error line, and the whole environment; it exits 3. */
const COMMAND = `echo "out key=\${ENV_KEY:+set} pk=\${PROFILE_KEY:+set} bk=\${BASH_KEY:+set} fy=$(command -v fy)"; echo err >&2; env | sort | grep -v '^_=' ; exit 3`;

let counter = 0;
interface Run {
  readonly code: number | string;
  readonly out: readonly string[];
  readonly err: readonly string[];
  readonly tree: string;
  /** What `command -v fy` printed in the command, with the ferret's folder written `~f`. */
  readonly fy: string;
}
/** Hurt or fixture of the folder of ours, then one command in a shell of the given shape; `damage` undefined = plain (no file of ours). */
function run(input: {
  shell: Shell;
  shape: 'lc' | 'snap';
  damage?: string;
  person?: string;
  personFile?: '.zshenv' | '.zprofile';
  ownName?: string;
  extraHome?: (home: string) => Record<string, string>;
}): Run {
  const n = counter++;
  const home = join(root, `h${n}`);
  const ferretHome = join(root, `f${n}`);
  const own = join(ferretHome, input.ownName ?? 'own');
  const other = join(home, 'other');
  const start = join(ferretHome, 'fy-start');
  for (const dir of [home, own, other, start]) mkdirSync(dir, { recursive: true });
  for (const dir of [own, other]) writeFileSync(join(dir, 'fy'), '#!/bin/sh\n', { mode: 0o755 });
  const base = `export ENV_KEY=made-up\nexport PATH="${other}:$PATH"\n`;
  const person = input.person ?? '';
  if (input.shell === 'zsh') {
    writeFileSync(join(home, '.zshenv'), base + (input.personFile === '.zprofile' ? '' : person));
    writeFileSync(
      join(home, '.zprofile'),
      `export PROFILE_KEY=made-up\n${input.personFile === '.zprofile' ? person : ''}`,
    );
    writeFileSync(join(home, '.zshrc'), '');
  } else {
    writeFileSync(join(home, '.bash_profile'), 'export PROFILE_KEY=made-up\n. ~/.bashrc\n');
    writeFileSync(join(home, '.bashrc'), base + person);
  }
  const personal = input.extraHome?.(home) ?? {};
  const env: Record<string, string> = { HOME: home, PATH: `${own}:/usr/bin:/bin`, SHLVL: '1', ...personal };
  const set: Record<string, string> = {};
  if (input.damage !== undefined) {
    // As the launch words do: the person's own two values travel under another name and ours stand in their place.
    for (const name of ['ZDOTDIR', 'BASH_ENV'] as const) {
      const mine = personal[name];
      if (mine === undefined) continue;
      delete env[name];
      set[`FY_USER_${name}`] = mine;
    }
    set.ZDOTDIR = start;
    set.BASH_ENV = join(start, 'bash-env');
    const files = startFiles({ own, dir: start });
    for (const name of START_FILE_NAMES) {
      const at = join(start, name);
      const text = files[name] ?? '';
      const firstOne = name === '.zshenv' || name === 'bash-env';
      const damage = input.damage;
      if (damage === 'gone' || (damage === 'first-gone' && firstOne)) continue;
      if (damage === 'zprofile-gone' && name === '.zprofile') continue;
      if (damage === 'folder') {
        mkdirSync(at);
        continue;
      }
      const cut =
        damage === 'half' ||
        (damage === 'zprofile-half' && name === '.zprofile') ||
        (damage === 'zlogin-half' && name === '.zlogin');
      writeFileSync(at, cut ? text.slice(0, text.length >> 1) : damage === 'empty' ? '' : text);
      if (damage === '0000' || (damage === 'zlogin-0000' && name === '.zlogin')) chmodSync(at, 0);
    }
  }
  const shell = programs[input.shell] as string;
  let argv: string[];
  if (input.shape === 'lc') argv = [shell, '-lc', COMMAND];
  else {
    // A ready snapshot: the person's exports, then the names of `set` again, then the command in an INNER shell (as Codex does).
    writeFileSync(join(home, 'snap.sh'), base);
    const exports = Object.entries(set).map(([k, v]) => `export ${k}=${q(v)}`);
    argv = [
      shell,
      '-c',
      [
        '__CODEX_SNAPSHOT_OVERRIDE_0=x',
        `. ${q(join(home, 'snap.sh'))}`,
        ...exports,
        'unset __CODEX_SNAPSHOT_OVERRIDE_0',
        `exec ${q(shell)} -c ${q(COMMAND)}`,
      ].join('\n'),
    ];
  }
  const before = tree(home);
  const done = Bun.spawnSync(argv, { cwd: home, env: { ...env, ...set }, stdin: 'ignore', timeout: 20_000 });
  const clean = (bytes: Uint8Array | undefined): string[] =>
    new TextDecoder()
      .decode(bytes)
      .split(home)
      .join('~')
      .split(ferretHome)
      .join('~f')
      .split('\n')
      .filter(line => !/^(PWD|OLDPWD)=/u.test(line));
  const out = clean(done.stdout);
  return {
    code: done.exitCode ?? `signal ${done.signalCode}`,
    fy: out.find(line => line.startsWith('out '))?.split(' fy=')[1] ?? '(the command did not run)',
    out,
    err: clean(done.stderr),
    tree: before === tree(home) ? 'unchanged' : 'CHANGED',
  };
}

/** Names, kinds and sizes of every file under a folder (a person's home): what the unchanged-home row compares before and after. */
function tree(dir: string): string {
  const lines: string[] = [];
  const walk = (folder: string): void => {
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      const info = statSync(path);
      lines.push(`${path}:${info.isDirectory() ? 'd' : info.size}:${info.mtimeMs}`);
      if (info.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return lines.join('\n');
}

/** Everything but the PATH line and the names of ours: the lines a damaged file of ours must not change. */
const without = (lines: readonly string[]): string[] =>
  lines.filter(line => !/^(PATH|ZDOTDIR|BASH_ENV|FY_USER_ZDOTDIR|FY_USER_BASH_ENV|FY_START_UNTIL|SHLVL)=/u.test(line));
const namesOfOurs = /^(ZDOTDIR|BASH_ENV|FY_USER_ZDOTDIR|FY_USER_BASH_ENV|FY_START_UNTIL)=/u;

const SHAPES = ['lc', 'snap'] as const;

describe.each(shells)('our start files in %s', shell => {
  const ourFy = (r: Run, name = 'own'): boolean => r.fy === `~f/${name}/fy`;

  test.each(SHAPES)(
    'a healthy set (%s): ours first, and everything but PATH equal to plain, no name of ours left',
    shape => {
      const plain = run({ shell, shape });
      const ours = run({ shell, shape, damage: 'ok' });
      expect(ours.code).toBe(plain.code);
      expect(ourFy(ours)).toBe(true);
      expect(ourFy(plain)).toBe(false);
      expect(without(ours.out)).toEqual(without(plain.out));
      expect(ours.err).toEqual(plain.err);
      if (shape === 'lc') expect(ours.out.filter(line => namesOfOurs.test(line))).toEqual([]);
    },
  );

  // a file that was cut in half proves itself broken, gives everything back and reads the person's file.
  test.each(['half', 'zprofile-half', 'zlogin-half'])(
    'cut in half (%s): equal to plain, no new error line, no name left',
    damage => {
      const plain = run({ shell, shape: 'lc' });
      const got = run({ shell, shape: 'lc', damage });
      expect(got.code).toBe(plain.code);
      expect(got.err).toEqual(plain.err);
      if (damage === 'half') expect(got.out.filter(line => namesOfOurs.test(line))).toEqual([]);
    },
  );

  // the command runs, with the same exit code, whatever happened to a file of ours while the ferret runs.
  test.each(['gone', '0000', 'empty', 'folder', 'first-gone'])(
    '%s: the command runs with its own exit code',
    damage => {
      const plain = run({ shell, shape: 'lc' });
      const got = run({ shell, shape: 'lc', damage });
      expect(got.code).toBe(plain.code);
      expect(got.out.some(line => line.startsWith('out '))).toBe(true);
      if (shell === 'bash') expect(without(got.out)).toEqual(without(plain.out));
    },
  );

  // A cut or missing file of ours hands everything back, and the person's own start files are read as in plain: their keys are there.
  test.each(['half', 'zprofile-half', 'zlogin-half', 'zprofile-gone'])(
    'a cut or missing file (%s) still lets the person’s own start files be read',
    damage => {
      const keys = (r: Run): string | undefined => r.out.find(line => line.startsWith('out '))?.split(' fy=')[0];
      const plain = run({ shell, shape: 'lc' });
      const got = run({ shell, shape: 'lc', damage });
      expect(keys(got)).toBe(keys(plain));
      expect(keys(got)).toContain('pk=set');
    },
  );

  test.skipIf(shell !== 'bash')(
    'a cut bash-env of ours still reads the person’s own BASH_ENV file, as plain Codex would',
    () => {
      const personal = (home: string): Record<string, string> => {
        const file = join(home, 'person-bash-env');
        writeFileSync(file, 'export BASH_KEY=made-up\n');
        return { BASH_ENV: file };
      };
      const keys = (r: Run): string | undefined => r.out.find(line => line.startsWith('out '))?.split(' fy=')[0];
      const plain = run({ shell, shape: 'lc', extraHome: personal });
      const whole = run({ shell, shape: 'lc', damage: 'ok', extraHome: personal });
      const cut = run({ shell, shape: 'lc', damage: 'half', extraHome: personal });
      expect(keys(plain)).toContain('bk=set');
      expect(keys(whole)).toBe(keys(plain));
      expect(keys(cut)).toBe(keys(plain));
    },
  );

  // our .zprofile or .zlogin bad: everything is still ours.
  test.each(['zprofile-gone', 'zprofile-half', 'zlogin-0000'])('%s: still ours', damage => {
    if (shell === 'bash') return;
    expect(ourFy(run({ shell, shape: 'lc', damage }))).toBe(true);
  });

  // a person's file that ends with an error: the command runs, exit code and error text as plain, ours first.
  test.each([
    ['return 4', 'return 4\n'],
    ['false', 'false\n'],
    ['syntax error', 'if then\n'],
  ])('the person’s file ends with %s: the command runs, error text as plain, ours first', (_name, person) => {
    for (const shape of SHAPES) {
      const plain = run({ shell, shape, person });
      const ours = run({ shell, shape, damage: 'ok', person });
      expect(ours.code).toBe(plain.code);
      expect(ours.err).toEqual(plain.err);
      expect(ourFy(ours)).toBe(true);
    }
  });

  // `exit` and `exec` end the command, with and without us.
  test('the person’s file calls exit 5: the command does not run, exit 5, exactly as plain', () => {
    const plain = run({ shell, shape: 'lc', person: 'exit 5\n' });
    const ours = run({ shell, shape: 'lc', damage: 'ok', person: 'exit 5\n' });
    expect(plain.code).toBe(5);
    expect(ours.code).toBe(5);
    expect(ours.out.some(line => line.startsWith('out '))).toBe(false);
  });

  test.each([
    ['exec of a stub', 'exec /bin/sh -c "echo STUB"\n'],
    ['exec of a missing program', 'exec /no/such/program\n'],
  ])('%s: the command does not run, exactly as plain', (_name, person) => {
    const plain = run({ shell, shape: 'lc', person });
    const ours = run({ shell, shape: 'lc', damage: 'ok', person });
    expect(ours.code).toBe(plain.code);
    expect(ours.out.some(line => line.startsWith('out '))).toBe(false);
    expect(ours.out.includes('STUB')).toBe(plain.out.includes('STUB'));
  });

  // exec only at a terminal (the usual way): not reached, and ours first.
  test('exec only at a terminal is not reached: the command runs and ours is first', () => {
    const ours = run({ shell, shape: 'lc', damage: 'ok', person: 'if [ -t 0 ]; then exec /no/such/program; fi\n' });
    expect(ours.code).toBe(3);
    expect(ourFy(ours)).toBe(true);
  });

  // nothing under the person's home is changed, written or created.
  test('no file under the person’s home changed: names, sizes and times equal before and after', () => {
    expect(run({ shell, shape: 'lc', damage: 'ok' }).tree).toBe('unchanged');
    expect(run({ shell, shape: 'snap', damage: 'ok' }).tree).toBe('unchanged');
  });

  // a folder with a space and a quote in its name.
  test('a folder with a space and a quote in OWN: ours first', () => {
    const ours = run({ shell, shape: 'lc', damage: 'ok', ownName: "o w'n" });
    expect(ourFy(ours, "o w'n")).toBe(true);
  });
});

// (the person's own ZDOTDIR and BASH_ENV, read once per shell, the command sees THEIR values) needs a counting file:
describe.each(shells)('the person’s own ZDOTDIR and BASH_ENV in %s', shell => {
  test('they are read the same number of times as plain, and the command sees THEIR values', () => {
    const readCount = (damage: string | undefined): { count: number; run: Run } => {
      const log = join(root, `reads-${counter}`);
      const result = run({
        shell,
        shape: 'lc',
        ...(damage === undefined ? {} : { damage }),
        extraHome: home => {
          const zdot = join(home, 'zdot');
          mkdirSync(zdot, { recursive: true });
          writeFileSync(join(zdot, '.zshenv'), `echo z >> ${q(log)}\nexport ENV_KEY=made-up\n`);
          const benv = join(home, 'person-bash-env');
          writeFileSync(benv, `echo b >> ${q(log)}\n`);
          return { ZDOTDIR: zdot, BASH_ENV: benv };
        },
      });
      const count = existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(line => line !== '').length
        : 0;
      return { count, run: result };
    };
    const plain = readCount(undefined);
    const ours = readCount('ok');
    expect(ours.count).toBe(plain.count);
    expect(ours.run.out.filter(line => /^(ZDOTDIR|BASH_ENV)=/u.test(line))).toEqual(
      plain.run.out.filter(line => /^(ZDOTDIR|BASH_ENV)=/u.test(line)),
    );
  });
});

// C7: the launch words, run for real: dash and bash as `sh`.
describe('the launch words, run for real (C7)', () => {
  const words = (input: {
    dir: string;
    env?: Record<string, string>;
    hurt?: 'rm' | '0' | 'dir' | 'empty';
    sh: 'dash' | 'bash';
  }): { code: number; out: string } => {
    mkdirSync(input.dir, { recursive: true });
    for (const [name, text] of Object.entries(startFiles({ own: '/o', dir: input.dir })))
      writeFileSync(join(input.dir, name), text);
    const file = join(input.dir, '.zprofile');
    if (input.hurt === 'rm') rmSync(file);
    if (input.hurt === '0') chmodSync(file, 0);
    if (input.hurt === 'dir') {
      rmSync(file);
      mkdirSync(file);
    }
    if (input.hurt === 'empty') writeFileSync(file, '');
    const prefix = [...startFilePrefix(input.dir)];
    if (input.sh === 'bash') prefix.splice(0, 1, 'bash', '--posix');
    const done = Bun.spawnSync(
      [
        'env',
        'SHLVL=1',
        ...prefix,
        'sh',
        '-c',
        'printf "SHLVL=%s " "$SHLVL"; for a in "$@"; do printf "[%s]" "$a"; done',
        'x',
        'word',
      ],
      {
        env: { PATH: '/usr/bin:/bin', ...(input.env ?? {}) },
        stdin: 'ignore',
      },
    );
    return { code: done.exitCode ?? -1, out: done.stdout.toString().split(root).join('~') };
  };
  const quiet = join(root, 'a b');

  test.each(['dash', 'bash'] as const)(
    '%s as sh: four files in order, SHLVL kept, ZDOTDIR and BASH_ENV words after the program',
    sh => {
      const got = words({ dir: quiet, sh });
      expect(got.code).toBe(0);
      expect(got.out).toBe(
        `SHLVL=1 [x][word][-c][shell_environment_policy.set.ZDOTDIR='~/a b'][-c][shell_environment_policy.set.BASH_ENV='~/a b/bash-env']`,
      );
    },
  );

  test('a person who has both ZDOTDIR and BASH_ENV: they are carried as FY_USER_*', () => {
    const got = words({ dir: join(root, 'c'), sh: 'dash', env: { ZDOTDIR: '/p/z d', BASH_ENV: '/p/be' } });
    expect(got.out).toContain(
      `[-c][shell_environment_policy.set.FY_USER_ZDOTDIR='/p/z d'][-c][shell_environment_policy.set.FY_USER_BASH_ENV='/p/be']`,
    );
  });

  test('a quote in the person’s value, or one of the four files gone, 0000, empty or a folder: plain Codex (no words), one sentence', () => {
    expect(words({ dir: join(root, 'd'), sh: 'dash', env: { ZDOTDIR: "/p/z'd" } }).out).toBe('SHLVL=1 [x][word]');
    for (const hurt of ['rm', '0', 'dir', 'empty'] as const)
      expect(words({ dir: join(root, `e-${hurt}`), sh: 'dash', hurt }).out).toBe('SHLVL=1 [x][word]');
  });
});
