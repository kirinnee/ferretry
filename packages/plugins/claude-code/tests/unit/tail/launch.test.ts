import { describe, expect, test } from 'bun:test';
import type { LinkedLaunchInput } from '@ferretry/kernel/contract';
import { linkedLaunch } from '../../../tail/launch.ts';

const ID = '0f0e3b4a-1111-4222-8333-944445555666';

function launch(more: Partial<LinkedLaunchInput> = {}) {
  const files = new Map<string, string>();
  const input: LinkedLaunchInput = {
    home: '/state/homes/f1',
    cwd: '/srv/work',
    mode: 'interactive',
    conversation: { kind: 'new', id: ID },
    instructions: 'Say hello --dangerously-skip-permissions',
    write: async (name, text) => void files.set(name, text),
    which: program => `/usr/local/bin/${program}`,
    hostEnvironment: { HOME: '/home/box' },
    ...more,
  };
  return { files, built: linkedLaunch.build(input) };
}

const command = async (more: Partial<LinkedLaunchInput> = {}): Promise<readonly string[]> => {
  const built = await launch(more).built;
  if ('failed' in built) throw new Error(built.failed);
  return built.command;
};

describe('a Claude Code launch on a linked machine', () => {
  test('is the launch builder command, asking before anything risky, with the sign-in of that machine', async () => {
    const argv = await command({ model: 'opus[1m]' });
    expect(argv.slice(0, 3)).toEqual(['env', 'CLAUDE_SECURESTORAGE_CONFIG_DIR=', 'env']);
    expect(argv).toContain('CLAUDE_CONFIG_DIR=/state/homes/f1');
    expect(argv.join(' ')).toContain('--permission-mode auto');
    expect(argv.join(' ')).toContain(`--session-id ${ID}`);
    expect(argv.join(' ')).toContain('--model opus[1m]');
    expect(argv).toContain('--strict-mcp-config');
    expect(argv.join(' ')).not.toContain('Say hello');
    expect(argv.join(' ')).not.toContain('bypassPermissions');
  });

  test('reads no setting of the project: user-only setting sources, as the local isolated launch does', async () => {
    const argv = await command();
    expect(argv).toContain('--setting-sources=user');
    expect(argv.filter(word => word.startsWith('--add-dir') || word.startsWith('--plugin-dir'))).toEqual([]);
    expect(argv).toContain('--strict-mcp-config');
    const config = argv.indexOf('--mcp-config');
    expect(argv[config + 1]).toBe('/state/homes/f1/mcp.json');
  });

  test('a resume names the conversation, and an auto ferret asks as much as any other', async () => {
    const argv = await command({ mode: 'auto', conversation: { kind: 'resume', id: ID } });
    expect(argv.join(' ')).toContain(`--resume ${ID}`);
    expect(argv.join(' ')).toContain('--permission-mode auto');
  });

  test('says which program the pane runs on to', async () => {
    const built = await launch().built;
    expect('execChain' in built && built.execChain).toEqual(['env', 'sh', 'claude']);
    expect(linkedLaunch.harness).toBe('claude-code');
    expect(linkedLaunch.keeps).toEqual(['projects']);
  });

  test.each([
    ['/home/box/.claude-work', 'CLAUDE_SECURESTORAGE_CONFIG_DIR=/home/box/.claude-work'],
    ['relative/dir', 'CLAUDE_SECURESTORAGE_CONFIG_DIR='],
    ['', 'CLAUDE_SECURESTORAGE_CONFIG_DIR='],
  ])('reads the sign-in from where that machine keeps it (%s)', async (directory, word) => {
    expect((await command({ hostEnvironment: { CLAUDE_CONFIG_DIR: directory } }))[1]).toBe(word);
  });

  test('writes a home with the instructions and no tool server, no hook and nobody else’s setting', async () => {
    const { files, built } = launch({ effort: 'high' });
    await built;
    expect(files.get('CLAUDE.md')).toBe('Say hello --dangerously-skip-permissions\n');
    expect(JSON.parse(files.get('mcp.json') ?? '{}')).toEqual({ mcpServers: {} });
    expect(files.get('launch-settings.json')).not.toContain('hooks');
    expect(JSON.parse(files.get('settings.json') ?? '{}')).toMatchObject({
      effortLevel: 'high',
      permissions: { defaultMode: 'auto' },
    });
    expect(files.size).toBe(5);
    // On the command line, for Claude reads no level from the file.
    const words = await command({ effort: 'high' });
    expect(words.slice(words.indexOf('--effort'), words.indexOf('--effort') + 2)).toEqual(['--effort', 'high']);
    expect(await command()).not.toContain('--effort');
  });

  test('a folder named to look like a command changes no word of the command', async () => {
    const odd = '/srv/a b\'"\n$(touch x);`y`';
    expect(await command({ cwd: odd })).toEqual(await command());
    const { files, built } = launch({ cwd: odd });
    await built;
    expect(Object.keys(JSON.parse(files.get('.claude.json') ?? '{}').projects)).toEqual([odd]);
  });

  test.each([
    ['model', { model: '--dangerously-skip-permissions' }],
    ['model', { model: 'a b' }],
    ['effort', { effort: '-c' }],
    ['conversation id', { conversation: { kind: 'new' as const, id: '-c x=y' } }],
  ])('refuses a %s that could not stand on a command line, writing nothing', async (word, more) => {
    const { files, built } = launch(more);
    expect(await built).toEqual({ failed: `the ${word} is not one this machine takes` });
    expect(files.size).toBe(0);
  });

  test('says so where Claude Code is not installed', async () => {
    expect(await launch({ which: () => undefined }).built).toEqual({
      failed: 'Claude Code is not installed on that machine',
    });
  });
});
