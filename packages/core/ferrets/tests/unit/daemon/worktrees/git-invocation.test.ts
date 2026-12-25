import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import {
  checkedLimit,
  GitNotInstalledError,
  GitProcessError,
  gitEnvironment,
  HARDENED_GIT_ARGUMENTS,
  isProgramMissing,
} from '../../../../daemon/lib/worktrees/git-invocation.ts';

test('a git limit is the value given, else the fallback, and a zero is a real limit', () => {
  expect(checkedLimit(5, 10, 'stdout limit')).toBe(5);
  expect(checkedLimit(undefined, 10, 'stdout limit')).toBe(10);
  expect(checkedLimit(0, 10, 'stdout limit')).toBe(0);
});

test('a git limit that is negative, fractional or not finite is refused naming the limit', () => {
  for (const value of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60]) {
    let refusal: unknown;
    try {
      checkedLimit(value, 10, 'stderr limit');
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(GitProcessError);
    expect((refusal as GitProcessError).code).toBe('invalid_limit');
    expect((refusal as GitProcessError).message).toBe('stderr limit must be a non-negative safe integer');
  }
});

test('the git environment keeps the caller variables, drops every inherited GIT_ one and pins the rest', () => {
  const environment = gitEnvironment(
    { PATH: '/bin', HOME: '/home/x', GIT_DIR: '/elsewhere', GIT_SSH_COMMAND: 'ssh -v', UNSET: undefined },
    false,
  );
  expect(environment.PATH).toBe('/bin');
  expect(environment.HOME).toBe('/home/x');
  expect(environment).not.toHaveProperty('UNSET');
  expect(environment).not.toHaveProperty('GIT_DIR');
  expect(environment).not.toHaveProperty('GIT_SSH_COMMAND');
  expect(environment).toMatchObject({
    LC_ALL: 'C',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
  });
  expect(environment).not.toHaveProperty('GIT_LITERAL_PATHSPECS');
});

test('literal pathspecs are switched on only when asked for', () => {
  expect(gitEnvironment({}, true).GIT_LITERAL_PATHSPECS).toBe('1');
});

test('git always runs without a pager, hooks or a filesystem monitor', () => {
  const joined = HARDENED_GIT_ARGUMENTS.join(' ');
  expect(joined).toContain('core.pager=cat');
  expect(joined).toContain('core.hooksPath=/dev/null');
  expect(joined).toContain('core.fsmonitor=false');
});

test('git missing is a readable 409 that ends with the advice it is given, and names the commonest lines without one', () => {
  const given = new GitNotInstalledError('Install it with `sudo apk add git`.');
  expect(given).toBeInstanceOf(ApiError);
  expect(given.name).toBe('GitNotInstalledError');
  expect(given.status).toBe(409);
  expect(given.code).toBe('git_not_installed');
  expect(given.message).toBe(
    'git is not on this computer, and this needs it. Install it with `sudo apk add git`. Then run this again.',
  );
  const anywhere = new GitNotInstalledError();
  expect(anywhere.message).toContain('sudo apt install git');
  expect(anywhere.message).toContain('sudo dnf install git');
  expect(anywhere.message).toContain('brew install git');
});

test('a missing program is told from a missing folder and from anything else, and nothing strange throws', () => {
  // Bun's own error for a program that is not on the search path.
  expect(isProgramMissing(Object.assign(new Error('Executable not found in $PATH: "git"'), { code: 'ENOENT' }))).toBe(
    true,
  );
  // ENOENT with no syscall: the same, whatever the words.
  expect(isProgramMissing(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBe(true);
  // A missing working folder is ENOENT from posix_spawn: git is there.
  expect(
    isProgramMissing(
      Object.assign(new Error("ENOENT: no such file or directory, posix_spawn 'git'"), {
        code: 'ENOENT',
        syscall: 'posix_spawn',
      }),
    ),
  ).toBe(false);
  expect(isProgramMissing(Object.assign(new Error('EACCES'), { code: 'EACCES' }))).toBe(false);
  for (const odd of [undefined, null, 'ENOENT', 42, {}]) expect(isProgramMissing(odd)).toBe(false);
});
