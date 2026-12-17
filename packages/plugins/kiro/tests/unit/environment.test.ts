import { expect, test } from 'bun:test';
import { isolatedCommand, isolatedEnvironment, isolatedProcessEnvironment } from '../../daemon/lib/environment.ts';

test('every private path sits under the ferret home, and KIRO_HOME is a sibling of HOME, never above it', () => {
  const env = isolatedEnvironment('/state/kiro/agent-homes/f1');
  // 3.8.1 ignores a KIRO_HOME that contains HOME (reason `contains-home`) and reads `$HOME/.kiro` instead (measured).
  expect(env.KIRO_HOME).toBe('/state/kiro/agent-homes/f1/kiro');
  expect(env.HOME).toBe('/state/kiro/agent-homes/f1/home');
  expect(`${env.HOME}/`.startsWith(`${env.KIRO_HOME}/`)).toBe(false);
  expect(env.XDG_DATA_HOME).toBe('/state/kiro/agent-homes/f1/xdg-data');
  expect(env.XDG_RUNTIME_DIR).toBe('/state/kiro/agent-homes/f1/xdg-runtime');
  expect(Object.values(env).every(path => path.startsWith('/state/kiro/agent-homes/f1'))).toBe(true);
});

test('a home that is relative, has dot segments or odd characters is refused', () => {
  for (const home of ['relative/home', '/a/../b', '/a/./b', '/a b/$(x)', '/']) {
    expect(() => isolatedEnvironment(home)).toThrow('canonical absolute private home');
  }
});

test('the command unsets host data pointers, keeps the Vault key variable, switches telemetry and self-update off', () => {
  const command = isolatedCommand('/h/f1', '/bin/kiro-cli', ['chat']);
  expect(command.slice(0, 1)).toEqual(['env']);
  for (const name of ['KIRO_DATA_DIR', 'KIRO_DEFAULT_SETTINGS', 'KIRO_SESSION_ID', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'])
    expect(command).toContain(name);
  expect(command).not.toContain('KIRO_API_KEY');
  expect(command).toContain('KIRO_DISABLE_TELEMETRY=1');
  expect(command).toContain('KIRO_NO_AUTO_UPDATE=1');
  expect(command).toContain('KIRO_HOME=/h/f1/kiro');
  expect(command.slice(-2)).toEqual(['/bin/kiro-cli', 'chat']);
});

test('a ferret that spends this machine’s own sign-in gets the host data folder and every other path stays private', () => {
  const env = isolatedEnvironment('/state/kiro/agent-homes/f1', '/home/owner/.local/share');
  expect(env.XDG_DATA_HOME).toBe('/home/owner/.local/share');
  const { XDG_DATA_HOME: _host, ...rest } = env;
  expect(Object.values(rest).every(path => path.startsWith('/state/kiro/agent-homes/f1/'))).toBe(true);
  expect(isolatedProcessEnvironment('/state/kiro/agent-homes/f1', '/data/xdg')).toMatchObject({
    XDG_DATA_HOME: '/data/xdg',
    KIRO_DISABLE_TELEMETRY: '1',
    KIRO_NO_AUTO_UPDATE: '1',
  });
  expect(isolatedCommand('/state/kiro/agent-homes/f1', '/bin/kiro-cli', ['chat'], '/data/xdg')).toContain(
    'XDG_DATA_HOME=/data/xdg',
  );
  // Without one, the data folder is private, as it always was.
  expect(isolatedEnvironment('/state/kiro/agent-homes/f1').XDG_DATA_HOME).toBe('/state/kiro/agent-homes/f1/xdg-data');
});

test('a host data folder that is not a canonical absolute path is refused, never passed on', () => {
  for (const bad of ['relative/share', '/a/../etc', '/a/./b', '/trailing/', '', '/with$dollar'])
    expect(() => isolatedEnvironment('/state/kiro/agent-homes/f1', bad)).toThrow('canonical absolute host data folder');
});
