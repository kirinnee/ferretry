import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLAUDE_AUTH_FAIL_ENV,
  CLAUDE_TOKEN_HANDOFF_ENV,
  homeText,
  launchCommand,
  TOKEN_FD_SCRIPT,
  TOKEN_LAUNCH_SETTINGS_ENV,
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

/**
 * Inside a (fake) tmux pane: `TMUX` is set and the PATH holds only what the test puts there. `tmux` is a script that
 * records its argv and exits as told, or is absent. Returns whether Claude ran and what the fake tmux was asked.
 */
async function runInPane(tmux: 'absent' | 'ok' | 'fails') {
  const bin = join(fixture, `pane-bin-${tmux}`);
  await mkdir(bin);
  for (const name of ['cat', 'grep', 'env', 'sh'])
    await symlink(Bun.which(name) ?? `/usr/bin/${name}`, join(bin, name));
  const tmuxLog = join(fixture, 'tmux.log');
  if (tmux !== 'absent') {
    await writeFile(join(bin, 'tmux'), `#!/bin/sh\necho "$@" >> '${tmuxLog}'\nexit ${tmux === 'ok' ? 0 : 1}\n`);
    await chmod(join(bin, 'tmux'), 0o755);
  }
  const [, ...args] = argvFor(true) as [string, ...string[]];
  const child = Bun.spawn([Bun.which('env') ?? '/usr/bin/env', ...args], {
    env: {
      PATH: bin,
      TMUX: '/tmp/fake-tmux,1,0',
      TMPDIR: tmp,
      FAKE_RECORD: record,
      FAKE_EXPECT_FILE: join(fixture, 'expect.txt'),
      [CLAUDE_TOKEN_HANDOFF_ENV]: FAKE_TOKEN,
    },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  const ran = await readFile(record, 'utf8').then(
    () => true,
    () => false,
  );
  const asked = await readFile(tmuxLog, 'utf8').catch(() => '');
  return { code, stderr, ran, asked };
}

describe('the tmux session clear fails closed (security review 1, M1)', () => {
  test('no tmux on the pane PATH: the launch stops before Claude, and says why without the token', async () => {
    const seen = await runInPane('absent');
    expect(seen.ran).toBe(false);
    expect(seen.code).not.toBe(0);
    expect(seen.stderr).toContain('could not be removed from the tmux session environment');
    expect(seen.stderr).not.toContain(FAKE_TOKEN);
  });

  test('tmux refuses the clear: the launch stops before Claude', async () => {
    const seen = await runInPane('fails');
    expect(seen.ran).toBe(false);
    expect(seen.code).not.toBe(0);
  });

  test('tmux clears it: the variable is named to tmux (never the value), and Claude starts with the token on fd 3', async () => {
    const seen = await runInPane('ok');
    expect(seen.ran).toBe(true);
    expect(seen.asked.trim()).toBe(`set-environment -u ${CLAUDE_TOKEN_HANDOFF_ENV}`);
    expect(JSON.parse(await readFile(record, 'utf8')).viaFd).toBe('yes');
  });

  test('the clear and the unset come BEFORE the /proc check, so a launch that stops there has left nothing behind', () => {
    const at = (needle: string) => TOKEN_FD_SCRIPT.indexOf(needle);
    expect(at('set-environment -u')).toBeGreaterThan(-1);
    expect(at('set-environment -u')).toBeLessThan(at('/proc/self/fd'));
    expect(at(`unset ${CLAUDE_TOKEN_HANDOFF_ENV}`)).toBeLessThan(at('/proc/self/fd'));
  });
});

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

  test('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB is never set (review 2, H3: it forces default permission mode and litters the folder)', async () => {
    const seen = await run(true, true);
    expect(seen.scrub).toBe('');
    expect(TOKEN_FD_SCRIPT).not.toContain('SUBPROCESS_ENV_SCRUB');
    expect(TOKEN_FD_SCRIPT).not.toContain('bwrap');
    expect(
      launchCommand({
        binary: '/x/claude',
        tokenLogin: true,
        home,
        permissionMode: 'auto',
        hasMcp: false,
        conversation: { kind: 'new', id: 'c' },
      }).join('\n'),
    ).not.toContain('SUBPROCESS_ENV_SCRUB=');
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
    expect(CLAUDE_TOKEN_HANDOFF_ENV).toBe('CLAUDE_FY_TOKEN_HANDOFF');
    expect(TOKEN_FD_SCRIPT).toContain('CLAUDE_FY_TOKEN_HANDOFF');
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
  test('a token launch pins every variable that outranks or redirects the fd token in the --settings overlay', () => {
    expect(JSON.parse(homeText({ ...inputs, tokenLogin: true }).overlay).env).toEqual({
      CLAUDE_CODE_OAUTH_TOKEN: '',
      ANTHROPIC_AUTH_TOKEN: '',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_UNIX_SOCKET: '',
      ANTHROPIC_CUSTOM_HEADERS: '',
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      CLAUDE_CODE_USE_BEDROCK: '',
      CLAUDE_CODE_USE_VERTEX: '',
      CLAUDE_CODE_USE_FOUNDRY: '',
      CLAUDE_CODE_USE_ANTHROPIC_AWS: '',
      CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '',
      CLAUDE_CODE_USE_MANTLE: '',
      CLAUDE_CODE_USE_GATEWAY: '',
      CLAUDE_CODE_REMOTE: '',
      NODE_TLS_REJECT_UNAUTHORIZED: '1',
      NODE_EXTRA_CA_CERTS: '',
    });
    expect(JSON.parse(homeText({ ...inputs, tokenLogin: true }).overlay).apiKeyHelper).toBe('');
    expect(JSON.parse(homeText({ ...inputs, tokenLogin: true }).overlay).env).toEqual(TOKEN_LAUNCH_SETTINGS_ENV);
  });
  test('any other launch carries no env in the overlay', () => {
    expect(JSON.parse(homeText(inputs).overlay).env).toBeUndefined();
    expect(JSON.parse(homeText(inputs).overlay).apiKeyHelper).toBeUndefined();
  });
});
