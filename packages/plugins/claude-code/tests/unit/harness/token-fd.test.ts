import { describe, expect, test } from 'bun:test';
import {
  CLAUDE_AUTH_FAIL_ENV,
  CLAUDE_TOKEN_HANDOFF_ENV,
  homeText,
  launchCommand,
  TOKEN_FD_SCRIPT,
  TOKEN_LAUNCH_SETTINGS_ENV,
} from '../../../daemon/lib/harness/launch.ts';

/**
 * The token's last hop and the tmux session clear, as TEXT: the order of the script's steps, what the launch argv carries,
 * and the pins in the overlay. The hand-off run FOR REAL (a POSIX shell, a pipe, a fake `claude`, a fake `tmux`) is the
 * integration file of this name (a unit test starts no program).
 */
const HOME = '/state/claude-code/agent-homes/f1';
const argvFor = (tokenLogin: boolean) =>
  launchCommand({
    binary: '/opt/bin/claude',
    tokenLogin,
    home: HOME,
    permissionMode: 'auto',
    conversation: { kind: 'new', id: 'c-1' },
  });

describe('the tmux session clear fails closed (security review 1, M1)', () => {
  test('the clear and the unset come BEFORE the /proc check, so a launch that stops there has left nothing behind', () => {
    const at = (needle: string) => TOKEN_FD_SCRIPT.indexOf(needle);
    expect(at('set-environment -u')).toBeGreaterThan(-1);
    expect(at('set-environment -u')).toBeLessThan(at('/proc/self/fd'));
    expect(at(`unset ${CLAUDE_TOKEN_HANDOFF_ENV}`)).toBeLessThan(at('/proc/self/fd'));
  });
});

describe('the token hand-off (as text)', () => {
  test('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB is never written into the script or the launch (review 2, H3: it forces default permission mode and litters the folder)', () => {
    // What Claude's own environment then holds is the integration file of this name, which runs the launch.
    expect(TOKEN_FD_SCRIPT).not.toContain('SUBPROCESS_ENV_SCRUB');
    expect(TOKEN_FD_SCRIPT).not.toContain('bwrap');
    expect(
      launchCommand({
        binary: '/x/claude',
        tokenLogin: true,
        home: HOME,
        permissionMode: 'auto',
        conversation: { kind: 'new', id: 'c' },
      }).join('\n'),
    ).not.toContain('SUBPROCESS_ENV_SCRUB=');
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
