import { expect, test } from 'bun:test';
import { isolatedCommand, isolatedEnvironment } from '../../daemon/lib/environment.ts';

const PROVIDER_NAMES = [
  'COPILOT_PROVIDER_TYPE',
  'COPILOT_PROVIDER_BASE_URL',
  'COPILOT_PROVIDER_API_KEY',
  'COPILOT_MODEL',
];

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

const unsetNames = (command: readonly string[]): string[] =>
  command.flatMap((word, index) => (command[index - 1] === '-u' ? [word] : []));

test('an inherited bring-your-own-provider setting is stripped when the login gives none of its own', () => {
  const unset = unsetNames(isolatedCommand('/h/f1', '/bin/copilot', []));
  for (const name of [
    'COPILOT_PROVIDER_TYPE',
    'COPILOT_PROVIDER_BASE_URL',
    'COPILOT_PROVIDER_API_KEY',
    'COPILOT_MODEL',
  ])
    expect(unset).toContain(name);
});

test('the file, command and header routes to another provider are stripped even when the login gives a provider', () => {
  const unset = unsetNames(isolatedCommand('/h/f1', '/bin/copilot', [], PROVIDER_NAMES));
  for (const name of [
    'COPILOT_PROVIDERS_CONFIG',
    'COPILOT_PROVIDER_API_KEY_COMMAND',
    'COPILOT_PROVIDER_HEADERS',
    'COPILOT_PROVIDER_MAX_PROMPT_TOKENS',
    'COPILOT_PROVIDER_MAX_OUTPUT_TOKENS',
  ])
    expect(unset).toContain(name);
});

test('the login’s own provider variables are NOT unset: they are the ones the Vault puts in the child', () => {
  const unset = unsetNames(isolatedCommand('/h/f1', '/bin/copilot', ['--yolo'], PROVIDER_NAMES));
  for (const name of PROVIDER_NAMES) expect(unset).not.toContain(name);
  expect(unset).toContain('GH_TOKEN');
  expect(unset).toContain('COPILOT_ALLOW_ALL');
});

test('a login that gives only the model keeps the model and still has the other provider variables stripped', () => {
  const unset = unsetNames(isolatedCommand('/h/f1', '/bin/copilot', [], ['COPILOT_MODEL']));
  expect(unset).not.toContain('COPILOT_MODEL');
  expect(unset).toContain('COPILOT_PROVIDER_API_KEY');
});
