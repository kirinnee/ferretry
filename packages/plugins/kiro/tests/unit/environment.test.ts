import { expect, test } from 'bun:test';
import { isolatedCommand, isolatedEnvironment } from '../../daemon/lib/environment.ts';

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
