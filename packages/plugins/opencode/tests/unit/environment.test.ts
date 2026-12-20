import { expect, test } from 'bun:test';
import {
  BUILT_IN_PROVIDER_ENVIRONMENT,
  BUILT_IN_PROVIDER_METADATA_ENVIRONMENT,
  isolatedAcpCommand,
  isolatedCommand,
  isProtectedName,
  isProviderShaped,
  providerOwnership,
  unsetNames as unsetList,
} from '../../daemon/lib/environment.ts';

/** The words `env -u NAME` unsets in a command. */
const unsetNames = (command: readonly string[]): string[] =>
  command.flatMap((word, index) => (command[index - 1] === '-u' ? [word] : []));

const home = '/h/f1';

/** What Ferrets reserves before any catalog is read. */
const isLoginOwned = (name: string): boolean => providerOwnership().owns(name);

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

test('both commands strip the SAME set, built from the one ownership policy', () => {
  const known = ['NEWCO_API_KEY', 'NEWCO_TENANT_CODE'];
  const pane = unsetNames(isolatedCommand(home, '/bin/opencode', [], ['NEWCO_API_KEY'], known));
  const acp = unsetNames(isolatedAcpCommand(home, '/bin/opencode', ['NEWCO_API_KEY'], known));
  expect(acp).toEqual(pane);
  expect(pane).toEqual([...providerOwnership(known).strip(['NEWCO_API_KEY'])]);
  expect(pane).toContain('NEWCO_TENANT_CODE');
  expect(pane).not.toContain('NEWCO_API_KEY');
});

test('the provider metadata beside a key (address and model selectors) is owned and stripped like the key', () => {
  const floor = unsetList([], []);
  for (const name of BUILT_IN_PROVIDER_METADATA_ENVIRONMENT) {
    expect(floor).toContain(name);
    expect(isLoginOwned(name)).toBe(true);
  }
  // The login may give its own address: it is then neither stripped nor lost (Ferrets keeps the login's own value).
  expect(unsetList(['OPENAI_BASE_URL'], [])).not.toContain('OPENAI_BASE_URL');
});

test('with no catalog every provider-shaped name is reserved, and nothing Ferretry or the shell owns is', () => {
  for (const name of [
    'NEWCO_API_KEY',
    'NEWCO_AUTH_TOKEN',
    'NEWCO_BEARER_TOKEN',
    'NEWCO_BASE_URL',
    'NEWCO_API_BASE',
    'NEWCO_ENDPOINT',
    'NEWCO_MODEL',
    'NEWCO_SMALL_FAST_MODEL',
    'NEWCO_ORG_ID',
    'NEWCO_RESOURCE_NAME',
    'NEWCO_ACCOUNT_ID',
    'OPENCODE_SERVER',
  ]) {
    expect(isLoginOwned(name)).toBe(true);
  }
  for (const name of [
    'FY_RELAY_ENDPOINT',
    'FERRET_MODEL',
    'GIT_SSH_COMMAND',
    'GITHUB_API_URL',
    'SSH_AUTH_SOCK',
    'TMUX_PANE',
    'PATH',
    'HOME',
    'NEWCO_REGION',
    'AWS_REGION',
  ])
    expect(isLoginOwned(name)).toBe(false);
  expect(isProviderShaped('OPENCODE_BASE_URL')).toBe(false);
  expect(isProviderShaped('NEWCO_API_KEY')).toBe(true);
});

test('what the catalog names beyond the shape is owned once read, and an unreadable catalog never loosens it', () => {
  expect(providerOwnership([]).owns('NEWCO_TENANT_CODE')).toBe(false);
  expect(providerOwnership(['NEWCO_TENANT_CODE']).owns('NEWCO_TENANT_CODE')).toBe(true);
  for (const name of providerOwnership(['NEWCO_TENANT_CODE']).strip())
    if (!unsetList([], []).includes(name)) expect(providerOwnership(['NEWCO_TENANT_CODE']).owns(name)).toBe(true);
  for (const name of providerOwnership().strip())
    if (name.endsWith('_KEY') || name.endsWith('_URL')) expect(providerOwnership().owns(name)).toBe(true);
});

test('a tool or Ferretry name a list names is never owned or stripped, from ANY source (built-in, catalog, shape)', () => {
  // The catalog lists GitHub account auth for a provider (GITHUB_TOKEN, GH_TOKEN): git and gh must keep it.
  const known = [
    'GITHUB_TOKEN',
    'GH_TOKEN',
    'GITHUB_API_KEY',
    'NPM_TOKEN',
    'NODE_AUTH_TOKEN',
    'DOCKER_API_KEY',
    'REAL_API_KEY',
  ];
  const owner = providerOwnership(known);
  for (const name of known.filter(name => name !== 'REAL_API_KEY')) {
    expect(owner.owns(name)).toBe(false);
    expect(owner.strip()).not.toContain(name);
    expect(isProviderShaped(name)).toBe(false);
  }
  expect(owner.owns('REAL_API_KEY')).toBe(true);
  expect(owner.strip()).toContain('REAL_API_KEY');
  // Both routes: the strip carries none of them, so git and gh keep their variables.
  const pane = unsetNames(isolatedCommand(home, '/bin/opencode', [], [], known));
  const acp = unsetNames(isolatedAcpCommand(home, '/bin/opencode', [], known));
  for (const name of ['GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_API_KEY', 'NPM_TOKEN', 'DOCKER_API_KEY']) {
    expect(pane).not.toContain(name);
    expect(acp).not.toContain(name);
  }
  expect(isProtectedName('GH_TOKEN')).toBe(true);
  expect(isProtectedName('OPENAI_API_KEY')).toBe(false);
});
