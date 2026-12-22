import { describe, expect, test } from 'bun:test';
import {
  API_KEY_SEED_NAME,
  API_KEY_SEED_SCRIPT,
  API_KEY_SEED_SHELL,
} from '../../../daemon/lib/harness/api-key-seed.ts';
import { launchCommand } from '../../../daemon/lib/harness/launch.ts';

/**
 * The launch argv: where the seed sits in it, and that its script is a constant. The seed itself, run in a real POSIX shell
 * over a temp home, is the integration file of this name (a unit test starts no program).
 */
describe('the launch argv', () => {
  test('runs claude through the fixed seed script, after env sets the home', () => {
    const argv = launchCommand({
      binary: '/opt/bin/claude',
      home: '/state/claude-code/agent-homes/f1',
      permissionMode: 'auto',
      conversation: { kind: 'new', id: 'c-1' },
    });
    expect(argv.slice(0, 12)).toEqual([
      'env',
      '-u',
      'CLAUDE_CODE_CHILD_SESSION',
      'CLAUDE_CONFIG_DIR=/state/claude-code/agent-homes/f1',
      'DISABLE_AUTOUPDATER=1',
      'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1',
      'CLAUDE_CODE_AUTH_FAIL_EXIT_MS=120000',
      API_KEY_SEED_SHELL,
      '-c',
      API_KEY_SEED_SCRIPT,
      API_KEY_SEED_NAME,
      '/opt/bin/claude',
    ]);
  });

  test('the seed script is a constant: nothing about a launch is interpolated into it', () => {
    const one = launchCommand({
      binary: '/a/claude',
      home: '/h/one',
      permissionMode: 'auto',
      conversation: { kind: 'new', id: 'c-1' },
    });
    const two = launchCommand({
      binary: '/b/claude',
      home: '/h/two',
      permissionMode: 'skip',
      model: 'claude-opus-5-5',
      conversation: { kind: 'resume', id: 'c-2' },
    });
    expect(one[one.indexOf(API_KEY_SEED_SHELL) + 2]).toBe(API_KEY_SEED_SCRIPT);
    expect(two[two.indexOf(API_KEY_SEED_SHELL) + 2]).toBe(API_KEY_SEED_SCRIPT);
    for (const word of ['/a/claude', '/b/claude', '/h/one', '/h/two', 'c-1', 'c-2', 'claude-opus-5-5'])
      expect(API_KEY_SEED_SCRIPT.includes(word)).toBe(false);
    // The value reaches jq through its environment, never as an argument a process listing would show.
    expect(API_KEY_SEED_SCRIPT.includes('--arg')).toBe(false);
    expect(API_KEY_SEED_SCRIPT.includes('$ENV.FY_SEED_KEY')).toBe(true);
  });
});
