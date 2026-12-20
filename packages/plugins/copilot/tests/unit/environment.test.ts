import { expect, test } from 'bun:test';
import { isolatedCommand, isolatedEnvironment, isProviderVariable } from '../../daemon/lib/environment.ts';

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

/** Every provider variable Copilot 1.0.121 reads (extracted from the pinned release's own bundle). */
const KNOWN_PROVIDER_VARIABLES = [
  'COPILOT_PROVIDER_TYPE',
  'COPILOT_PROVIDER_BASE_URL',
  'COPILOT_PROVIDER_API_KEY',
  'COPILOT_PROVIDER_BEARER_TOKEN',
  'COPILOT_PROVIDER_API_KEY_COMMAND',
  'COPILOT_PROVIDER_HEADERS',
  'COPILOT_PROVIDER_WIRE_API',
  'COPILOT_PROVIDER_WIRE_MODEL',
  'COPILOT_PROVIDER_MODEL_ID',
  'COPILOT_PROVIDER_AZURE_API_VERSION',
  'COPILOT_PROVIDER_GHES_HOST',
  'COPILOT_PROVIDER_GHES_TOKEN',
  'COPILOT_PROVIDER_MAX_PROMPT_TOKENS',
  'COPILOT_PROVIDER_MAX_OUTPUT_TOKENS',
  'COPILOT_PROVIDER_TRANSPORT',
  'COPILOT_PROVIDER_VISION',
  'COPILOT_PROVIDERS_CONFIG',
  'COPILOT_ENABLE_ALT_PROVIDERS',
  'COPILOT_MODEL',
];

test('every provider variable Copilot reads is unset unless it is one of the four a login may set', () => {
  const unset = unsetNames(isolatedCommand('/h/f1', '/bin/copilot', [], PROVIDER_NAMES));
  for (const name of KNOWN_PROVIDER_VARIABLES)
    if (PROVIDER_NAMES.includes(name)) expect(unset).not.toContain(name);
    else expect(unset).toContain(name);
});

test('a name outside the four is never kept, whatever the launch says it provides', () => {
  const unset = unsetNames(
    isolatedCommand('/h/f1', '/bin/copilot', [], [...PROVIDER_NAMES, 'COPILOT_PROVIDER_BEARER_TOKEN']),
  );
  expect(unset).toContain('COPILOT_PROVIDER_BEARER_TOKEN');
});

test('only the login may set a provider variable: every name Copilot reads for a provider is reserved, nothing else is', () => {
  for (const name of [...KNOWN_PROVIDER_VARIABLES, 'COPILOT_PROVIDER_SOMETHING_NEW'])
    expect(isProviderVariable(name)).toBe(true);
  for (const name of ['COPILOT_HOME', 'COPILOT_GITHUB_TOKEN', 'PATH', 'MODEL', 'COPILOT_MODEL_FAMILY'])
    expect(isProviderVariable(name)).toBe(false);
});
