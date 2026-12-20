import { expect, test } from 'bun:test';
import {
  BUILT_IN_PROVIDER_ENVIRONMENT,
  isLoginOwned,
  isolatedCommand,
  unsetNames as unsetList,
} from '../../daemon/lib/environment.ts';

/** The words `env -u NAME` unsets in a command. */
const unsetNames = (command: readonly string[]): string[] =>
  command.flatMap((word, index) => (command[index - 1] === '-u' ? [word] : []));

const home = '/h/f1';

test('every well-known provider key variable is stripped when the login gives none of its own', () => {
  const unset = unsetNames(isolatedCommand(home, '/bin/opencode', []));
  for (const name of [
    'ZHIPU_API_KEY',
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY',
    'DEEPSEEK_API_KEY',
    'OPENROUTER_API_KEY',
    'GEMINI_API_KEY',
    'AWS_BEARER_TOKEN_BEDROCK',
  ])
    expect(unset).toContain(name);
});

test('the login’s own provider variables are NOT unset: they are the ones the Vault puts in the child', () => {
  const unset = unsetNames(isolatedCommand(home, '/bin/opencode', [], ['ZHIPU_API_KEY']));
  expect(unset).not.toContain('ZHIPU_API_KEY');
  expect(unset).toContain('DEEPSEEK_API_KEY');
  expect(unset).toContain('OPENCODE_CONFIG');
});

test('provider variables the catalog knows beyond the built-in list are stripped too, except the login’s own', () => {
  const unset = unsetNames(
    isolatedCommand(home, '/bin/opencode', [], ['NEWCO_API_KEY'], ['NEWCO_API_KEY', 'OTHERCO_API_KEY']),
  );
  expect(unset).toContain('OTHERCO_API_KEY');
  expect(unset).not.toContain('NEWCO_API_KEY');
});

test('a login can never un-strip an OpenCode selector by naming it', () => {
  const unset = unsetNames(isolatedCommand(home, '/bin/opencode', [], ['OPENCODE_CONFIG', 'OPENCODE_SERVER']));
  expect(unset).toContain('OPENCODE_CONFIG');
  expect(unset).toContain('OPENCODE_SERVER');
});

test('no provider key value or file path of a provider ever appears in the argv', () => {
  const command = isolatedCommand(home, '/bin/opencode', ['--session', 'ses_x'], ['ZHIPU_API_KEY']);
  expect(command.join(' ')).not.toContain('ZHIPU_API_KEY=');
});

test('every name the built-in list strips is also one the login reserves, so strip and reservation never disagree about it', () => {
  for (const name of BUILT_IN_PROVIDER_ENVIRONMENT) expect(isLoginOwned(name)).toBe(true);
  // A name no list knows is reserved when it is key-shaped (it cannot be stripped by name: the declared residual) and free when not.
  expect(isLoginOwned('NEWCO_API_KEY')).toBe(true);
  expect(isLoginOwned('OPENCODE_DB')).toBe(true);
  expect(isLoginOwned('NEWCO_REGION')).toBe(false);
});

test('with no catalog read the built-in list and the selectors still hold, and a login only ever un-strips a provider name', () => {
  const floor = unsetList([], []);
  expect(floor).toContain('OPENCODE_CONFIG');
  for (const name of BUILT_IN_PROVIDER_ENVIRONMENT) expect(floor).toContain(name);
  const given = unsetList(['ZHIPU_API_KEY', 'OPENCODE_SERVER', 'NEWCO_API_KEY'], ['NEWCO_API_KEY', 'OTHER_API_KEY']);
  expect(given).not.toContain('ZHIPU_API_KEY');
  expect(given).not.toContain('NEWCO_API_KEY');
  expect(given).toContain('OTHER_API_KEY');
  expect(given).toContain('OPENCODE_SERVER');
  expect(new Set(given).size).toBe(given.length);
});
