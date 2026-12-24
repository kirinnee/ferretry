/**
 * `scripts/release/nix-update.sh`, run for real against a made-up home and stub `fy`, `nix` and `tmux` programs. The stubs
 * write every call into one log, so a case can say what ran, in which order, and above all what did NOT run. PATH holds the
 * stubs and the plain tools only: no case can reach a real Ferretry or a real nix profile of the machine it runs on.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, '..', 'nix-update.sh');
const BASH = Bun.which('bash') ?? '/bin/bash';
const REAL_TOOLS = 'awk basename cat cp cut date df dirname du find grep mktemp mv readlink rm sed sort tail'.split(
  ' ',
);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Machine {
  readonly version?: string;
  readonly homeJson?: boolean;
  readonly entry?: boolean;
  /** Shell lines a stub runs before its own answer, by the call it stands in front of (`nix profile upgrade`, `fy daemon stop`). */
  readonly before?: Readonly<Record<string, string>>;
  /** Free space `df` reports in KiB; the real `df` when absent. */
  readonly freeKb?: number;
  /** The build the branch holds now; `old` is what the profile holds. */
  readonly newest?: string;
}

const machine = (made: Machine = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'nix-update-'));
  dirs.push(root);
  const bin = join(root, 'bin');
  const user = join(root, 'user');
  const home = join(user, '.ferretry');
  const profiles = join(user, 'profiles');
  const log = join(root, 'calls.log');
  for (const dir of [bin, profiles, join(home, 'state/terminals')]) mkdirSync(dir, { recursive: true });
  for (const tool of REAL_TOOLS) symlinkSync(Bun.which(tool) ?? `/usr/bin/${tool}`, join(bin, tool));
  if (made.homeJson !== false) writeFileSync(join(home, 'home.json'), '{}');
  writeFileSync(join(home, 'state/board'), 'old data');
  writeFileSync(join(root, 'running'), '');
  symlinkSync('profile-7-link', join(profiles, 'profile'));
  writeFileSync(join(profiles, 'profile-7-link'), 'old');
  symlinkSync(join(profiles, 'profile'), join(user, '.nix-profile'));
  writeFileSync(log, '');

  const stub = (name: string, body: string): void => {
    rmSync(join(bin, name), { force: true });
    const hooks = Object.entries(made.before ?? {})
      .filter(([call]) => call.startsWith(`${name} `))
      .map(([call, act]) => `case "$*" in "${call.slice(name.length + 1)}"*) ${act} ;; esac`);
    writeFileSync(join(bin, name), [`#!${BASH}`, `echo "${name} $*" >>'${log}'`, ...hooks, body, ''].join('\n'));
    chmodSync(join(bin, name), 0o755);
  };
  stub(
    'fy',
    `case "$*" in
      --version) echo '${made.version ?? '5.0.0'}' ;;
      'daemon stop') rm -f '${root}/running' ;;
      'daemon restart') : >'${root}/running' ;;
      'daemon status') [ -e '${root}/running' ] ;;
    esac`,
  );
  stub(
    'nix',
    `held="$(cat '${profiles}/profile')"
    case "$*" in
      'profile list --json') echo '{}' ;;
      *storePaths*) ${made.entry === false ? 'exit 1' : 'printf %s "/nix/store/$held"'} ;;
      *originalUrl*) printf %s 'git+https://example.test/repo?ref=branch' ;;
      *attrPath*) printf %s 'packages.x.v5' ;;
      build*) echo '/nix/store/${made.newest ?? 'new'}' ;;
      'profile upgrade'*) echo '${made.newest ?? 'new'}' >'${profiles}/profile-8-link'; ln -sfn profile-8-link '${profiles}/profile' ;;
      'profile rollback'*) ln -sfn "profile-\${*: -1}-link" '${profiles}/profile' ;;
    esac`,
  );
  symlinkSync(Bun.which('ln') ?? '/bin/ln', join(bin, 'ln'));
  stub('tmux', `case "$*" in *list-sessions*) echo fy-one; echo fy-two; echo other ;; esac`);
  if (made.freeKb !== undefined) stub('df', `printf 'h\\nd 1 1 ${String(made.freeKb)} 1%% /\\n'`);

  const run = (args: readonly string[], stdin = '') => {
    const ran = Bun.spawnSync([BASH, SCRIPT, ...args], {
      env: { HOME: user, PATH: bin, TMPDIR: root },
      stdin: Buffer.from(stdin),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: ran.exitCode, out: ran.stdout.toString(), err: ran.stderr.toString() };
  };
  return {
    home,
    run,
    calls: (): string[] => readFileSync(log, 'utf8').split('\n').filter(Boolean),
    clearCalls: (): void => writeFileSync(log, ''),
    beside: (): string[] =>
      readdirSync(user)
        .filter(name => name.startsWith('.ferretry'))
        .sort(),
    data: (folder = '.ferretry'): string => readFileSync(join(user, folder, 'state/board'), 'utf8'),
    write: (text: string): void => writeFileSync(join(home, 'state/board'), text),
    running: (): boolean => existsSync(join(root, 'running')),
    program: (): string => readFileSync(join(profiles, 'profile'), 'utf8').trim(),
    otherProfileChange: (): void => {
      writeFileSync(join(profiles, 'profile-9-link'), 'new');
      rmSync(join(profiles, 'profile'));
      symlinkSync('profile-9-link', join(profiles, 'profile'));
    },
    cleanOldGenerations: (): void => rmSync(join(profiles, 'profile-7-link')),
  };
};

const touched = (calls: readonly string[]): string[] =>
  calls.filter(call => /daemon (stop|restart|start)|profile (upgrade|rollback)|kill-server|^nix build/u.test(call));

describe('refuses a machine that is not a Nix install of Ferretry 5, before anything is stopped', () => {
  const refused: readonly (readonly [string, Machine])[] = [
    ['a Ferretry 4 folder', { homeJson: false }],
    ['fy of version 4', { version: '4.297.4' }],
    ['a version whose second number is 5', { version: '4.5.0' }],
    ['no such entry in the nix profile', { entry: false }],
  ];
  for (const [name, made] of refused)
    for (const mode of ['update', 'back'])
      test(`${mode}: ${name}`, () => {
        const it = machine(made);
        const ran = it.run([mode], '\n');
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('this is not a Nix install of Ferretry 5');
        expect(ran.err).toContain('NOT done. Nothing was changed.');
        expect(touched(it.calls())).toEqual([]);
        expect(it.running()).toBe(true);
        expect(it.beside()).toEqual(['.ferretry']);
      });

  test('no word at the end of the line: nothing runs', () => {
    const it = machine();
    expect(it.run([]).code).toBe(1);
    expect(it.calls()).toEqual([]);
  });
});

describe('update', () => {
  test('builds, stops, copies, upgrades and starts again, in this order; the copy holds the old data', () => {
    const it = machine();
    const ran = it.run(['update']);
    expect(ran.err).toBe('');
    expect(ran.code).toBe(0);
    expect(touched(it.calls())).toEqual([
      'nix build --no-link --print-out-paths --refresh git+https://example.test/repo?ref=branch#packages.x.v5',
      'fy daemon stop',
      'nix profile upgrade --refresh v5',
      'fy daemon restart',
    ]);
    const [, copy = '', generation = ''] = it.beside();
    expect(copy).toMatch(/^\.ferretry-before-\d{8}-\d{6}$/u);
    expect(generation).toBe(`${copy}.nix-generation`);
    expect(it.data(copy)).toBe('old data');
    expect(it.program()).toBe('new');
    expect(ran.out.trimEnd().split('\n').at(-1)).toContain('Ferretry is updated. The copy from before is at ');
  });

  test('says what it will do in four sentences before it does anything', () => {
    const out = machine().run(['update']).out;
    expect(out.match(/^📝 [1-4]\. /gmu)).toHaveLength(4);
  });

  test('nothing new: Ferretry is not stopped and no copy is made', () => {
    const it = machine({ newest: 'old' });
    const ran = it.run(['update']);
    expect(ran.code).toBe(0);
    expect(ran.out).toContain('You already have the newest version. Nothing was changed.');
    expect(it.calls()).not.toContain('fy daemon stop');
    expect(it.beside()).toEqual(['.ferretry']);
  });

  const untouched: readonly (readonly [string, Machine])[] = [
    ['the build fails', { before: { 'nix build': 'exit 1' } }],
    ['the disk is too full', { freeKb: 1 }],
  ];
  for (const [name, made] of untouched)
    test(`${name}: the running daemon is not touched`, () => {
      const it = machine(made);
      const ran = it.run(['update']);
      expect(ran.code).toBe(1);
      expect(ran.err).toContain('NOT done. Nothing was changed.');
      expect(it.calls().filter(call => call.startsWith('fy daemon'))).toEqual([]);
      expect(it.beside()).toEqual(['.ferretry']);
    });

  test('a daemon started while the data was copied: no update, and the copy is never taken for a good one', () => {
    const it = machine({ before: { 'fy daemon status': 'exit 0' } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('was started while its data was copied');
    expect(it.program()).toBe('old');
    expect(it.beside().filter(name => /-before-.*\d$/u.test(name))).toEqual([]);
    expect(it.running()).toBe(true);
    expect(it.run(['back'], '\n').err).toContain('there is no copy');
  });

  test('the upgrade fails: Ferretry runs again on the old version and the last line does not say updated', () => {
    const it = machine({ before: { 'nix profile upgrade': 'exit 1' } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(1);
    expect(it.running()).toBe(true);
    expect(it.data()).toBe('old data');
    expect(ran.out).not.toContain('Ferretry is updated');
    expect(ran.err.trimEnd().split('\n').at(-1)).toContain('NOT done. Your data is complete');
  });

  test('nix says it upgraded but still holds the old version: that is not called updated', () => {
    const ran = machine({ before: { 'nix profile upgrade': 'exit 0' } }).run(['update']);
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('nix still holds the old version');
    expect(ran.out).not.toContain('Ferretry is updated');
  });

  test('Ferretry does not start again: that is the last thing said', () => {
    const ran = machine({ before: { 'fy daemon restart': 'exit 1' } }).run(['update']);
    expect(ran.code).toBe(1);
    expect(ran.err.trimEnd().split('\n').at(-1)).toContain('But Ferretry did not start: run fy daemon logs');
  });
});

describe('back', () => {
  const updated = (made: Machine = {}) => {
    const it = machine(made);
    expect(it.run(['update']).code).toBe(0);
    it.write('new data');
    it.clearCalls();
    return it;
  };

  test('brings back the program and the data, ends the ferrets first, and keeps the newer data and the copy', () => {
    const it = updated();
    const ran = it.run(['back'], '\n');
    expect(ran.err).toBe('');
    expect(ran.code).toBe(0);
    expect(touched(it.calls())).toEqual([
      'fy daemon stop',
      `tmux -S ${it.home}/state/terminals/tmux.sock kill-server`,
      'nix profile rollback --to 7',
      'fy daemon restart',
    ]);
    expect(ran.out).toContain('It ends the ferrets that run now (2).');
    expect(it.data()).toBe('old data');
    expect(it.program()).toBe('old');
    const newer = it.beside().find(name => name.includes('-newer-')) ?? '';
    expect(it.data(newer)).toBe('new data');
    expect(it.beside().filter(name => /-before-.*\d$/u.test(name))).toHaveLength(1);
  });

  test('another change to the nix profile since the update: it still finds the build of the copy', () => {
    const it = updated();
    it.otherProfileChange();
    expect(it.run(['back'], '\n').code).toBe(0);
    expect(it.program()).toBe('old');
  });

  test('nobody presses Enter: nothing is touched', () => {
    const it = updated();
    const ran = it.run(['back']);
    expect(ran.code).toBe(1);
    expect(touched(it.calls())).toEqual([]);
    expect(it.data()).toBe('new data');
  });

  test('the old version was cleaned from nix: refused before anything is stopped', () => {
    const it = updated();
    it.cleanOldGenerations();
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('was cleaned from Nix');
    expect(touched(it.calls())).toEqual([]);
  });

  test('nix goes back to another version than the one of the copy: the data is not moved', () => {
    const it = updated({ before: { 'nix profile rollback': 'exit 0' } });
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('nix did not go back to the version of that copy');
    expect(ran.out).not.toContain('You are back');
    expect(it.data()).toBe('new data');
  });

  test('the rollback fails: the newer data stays where it is and Ferretry runs again', () => {
    const it = updated({ before: { 'nix profile rollback': 'exit 1' } });
    expect(it.run(['back'], '\n').code).toBe(1);
    expect(it.data()).toBe('new data');
    expect(it.running()).toBe(true);
  });
});

test('a download cut at any line does nothing and says so', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  const lines = text.trimEnd().split('\n');
  for (const kept of [4, 40, lines.length - 1]) {
    const it = machine();
    const cut = join(it.home, '..', 'cut.sh');
    writeFileSync(cut, `${lines.slice(0, kept).join('\n')}\n`);
    const ran = Bun.spawnSync([BASH, cut, 'update'], {
      env: { HOME: join(it.home, '..'), PATH: '/nowhere' },
      stderr: 'pipe',
    });
    expect(ran.exitCode).not.toBe(0);
    expect(it.calls()).toEqual([]);
  }
});
