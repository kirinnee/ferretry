import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLAUDE_AUTH_FAIL_ENV,
  CLAUDE_TOKEN_HANDOFF_ENV,
  homeText,
  launchCommand,
  TOKEN_FD_SCRIPT,
} from '../../../daemon/lib/harness/launch.ts';

/**
 * The token's last hop, run FOR REAL (a POSIX shell, a FIFO, a fake `claude`). Every assertion compares booleans or counts:
 * a failure never prints the token.
 */
const FAKE_TOKEN = `sk-ant-oat01-${'Fake0'.repeat(20)}`;

let fixture: string;
let home: string;
let record: string;
let tmp: string;

beforeEach(async () => {
  fixture = await mkdtemp(join(tmpdir(), 'claude-token-fd-unit-'));
  home = join(fixture, 'agent-homes/f1');
  record = join(fixture, 'record.json');
  tmp = join(fixture, 'tmp');
  await mkdir(home, { recursive: true, mode: 0o700 });
  await mkdir(tmp);
  await mkdir(join(fixture, 'bin'));
  // The expected value travels in a FILE, never in the environment the test inspects.
  await writeFile(join(fixture, 'expect.txt'), FAKE_TOKEN);
  // The fake claude is what a ferret's Claude is to its Bash tool: it reports what it can see of the token.
  await writeFile(
    join(fixture, 'bin/claude'),
    [
      '#!/bin/sh',
      'T="$(cat "$FAKE_EXPECT_FILE")"',
      'viaFd=no; [ "$(cat /proc/self/fd/3 2>/dev/null)" = "$T" ] && viaFd=yes',
      'inEnv=no; [ -n "${FY_CLAUDE_TOKEN+x}" ] && inEnv=yes',
      'inEnviron=no; grep -aq -- "$T" /proc/self/environ && inEnviron=yes',
      'inParent=no; grep -aq -- "$T" /proc/$PPID/environ 2>/dev/null && inParent=yes',
      'inPrintenv=no; env | grep -aq -- "$T" && inPrintenv=yes',
      'printf \'{"viaFd":"%s","inEnv":"%s","inEnviron":"%s","inParent":"%s","inPrintenv":"%s","fdVar":"%s","scrub":"%s"}\' "$viaFd" "$inEnv" "$inEnviron" "$inParent" "$inPrintenv" "$CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR" "${CLAUDE_CODE_SUBPROCESS_ENV_SCRUB:-}" > "$FAKE_RECORD"',
      'exit 0',
      '',
    ].join('\n'),
  );
  await chmod(join(fixture, 'bin/claude'), 0o755);
});
afterEach(async () => {
  await rm(fixture, { recursive: true, force: true });
});

const argvFor = (tokenLogin: boolean) =>
  launchCommand({
    binary: join(fixture, 'bin/claude'),
    tokenLogin,
    home,
    permissionMode: 'auto',
    hasMcp: false,
    conversation: { kind: 'new', id: 'c-1' },
  });

async function run(tokenLogin: boolean, withToken: boolean) {
  const [program, ...args] = argvFor(tokenLogin) as [string, ...string[]];
  const child = Bun.spawn([program, ...args], {
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      TMPDIR: tmp,
      FAKE_RECORD: record,
      FAKE_EXPECT_FILE: join(fixture, 'expect.txt'),
      ...(withToken ? { [CLAUDE_TOKEN_HANDOFF_ENV]: FAKE_TOKEN } : {}),
    },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  });
  await child.exited;
  return JSON.parse(await readFile(record, 'utf8')) as Record<string, string>;
}

describe('the token hand-off (a real shell, a fake claude)', () => {
  test('the token reaches Claude through fd 3 and through nothing else', async () => {
    const seen = await run(true, true);
    expect(seen.viaFd).toBe('yes');
    expect(seen.inEnv).toBe('no');
    expect(seen.inEnviron).toBe('no');
    expect(seen.inPrintenv).toBe('no');
    expect(seen.fdVar).toBe('3');
  });

  test('the shell that ran the hand-off is the one that execed Claude: its environ held no token after the unset', async () => {
    // The parent of the fake claude is the test's own spawn (env → sh → claude is ONE process after the execs), so what
    // `/proc/$PPID/environ` shows is this process's, which never held the token.
    expect((await run(true, true)).inParent).toBe('no');
  });

  test('no file is left behind in TMPDIR', async () => {
    await run(true, true);
    expect(await readdir(tmp)).toEqual([]);
  });

  test('scrub is asked for only where bubblewrap is', async () => {
    const seen = await run(true, true);
    const hasBwrap = Bun.which('bwrap') !== null;
    expect(seen.scrub).toBe(hasBwrap ? '1' : '');
  });

  test('a launch with the flag and no token variable changes nothing about the environment', async () => {
    const seen = await run(true, false);
    expect(seen.viaFd).toBe('no');
    expect(seen.inEnv).toBe('no');
    expect(seen.fdVar).toBe('');
  });

  test('a launch without the flag is the plain seeded one: no token script in it', () => {
    expect(argvFor(false).some(word => word.includes('FY_TOKEN_END'))).toBe(false);
    expect(argvFor(true).some(word => word.includes('FY_TOKEN_END'))).toBe(true);
  });

  test('every launch, token or not, sets the auth-failure exit', () => {
    for (const flag of [true, false])
      expect(argvFor(flag)).toContain(
        `CLAUDE_CODE_AUTH_FAIL_EXIT_MS=${CLAUDE_AUTH_FAIL_ENV.CLAUDE_CODE_AUTH_FAIL_EXIT_MS}`,
      );
    expect(CLAUDE_AUTH_FAIL_ENV.CLAUDE_CODE_AUTH_FAIL_EXIT_MS).toBe('120000');
  });

  test('the handoff name is the one Logins sets (pinned on both sides)', () => {
    expect(CLAUDE_TOKEN_HANDOFF_ENV).toBe('FY_CLAUDE_TOKEN');
    expect(TOKEN_FD_SCRIPT).toContain('FY_CLAUDE_TOKEN');
  });

  test('the script is a constant: no token, no placeholder to fill', () => {
    expect(TOKEN_FD_SCRIPT).not.toContain('sk-ant');
  });
});

describe('a repo cannot swap the account', () => {
  const inputs = {
    folder: '/work',
    permissionMode: 'auto' as const,
    instructions: [],
    parts: [],
    settings: new Map(),
    hooks: new Map(),
  };
  test('a token launch blanks CLAUDE_CODE_OAUTH_TOKEN in the --settings overlay', () => {
    expect(JSON.parse(homeText({ ...inputs, tokenLogin: true }).overlay).env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: '' });
  });
  test('any other launch carries no env in the overlay', () => {
    expect(JSON.parse(homeText(inputs).overlay).env).toBeUndefined();
  });
});
