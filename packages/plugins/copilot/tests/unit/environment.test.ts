import { expect, test } from 'bun:test';
import { isolatedCommand, isolatedEnvironment } from '../../daemon/lib/environment.ts';

test('every private path sits under the ferret home, and COPILOT_HOME is the home itself', () => {
  const env = isolatedEnvironment('/state/copilot/agent-homes/f1');
  expect(env.COPILOT_HOME).toBe('/state/copilot/agent-homes/f1');
  expect(Object.values(env).every(path => path.startsWith('/state/copilot/agent-homes/f1'))).toBe(true);
});

test('a home that is relative, has dot segments or odd characters is refused', () => {
  for (const home of ['relative/home', '/a/../b', '/a/./b', '/a b/$(x)', '/']) {
    expect(() => isolatedEnvironment(home)).toThrow('canonical absolute private home');
  }
});

test('the command unsets host tokens, keeps the Vault token variable and puts the binary and arguments last', () => {
  const command = isolatedCommand('/h/f1', '/bin/copilot', ['--yolo']);
  expect(command.slice(0, 1)).toEqual(['env']);
  expect(command).toContain('GH_TOKEN');
  expect(command).toContain('GITHUB_TOKEN');
  expect(command).not.toContain('COPILOT_GITHUB_TOKEN');
  expect(command.slice(-2)).toEqual(['/bin/copilot', '--yolo']);
});
