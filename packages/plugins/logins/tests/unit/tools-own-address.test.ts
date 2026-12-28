import { describe, expect, test } from 'bun:test';
import { type LoginFile, opencodeKeyAnswer, standsAtPresetAddress } from '../../contract/index.ts';
import { sampleLogin } from '../../contract/testing/index.ts';
import { kindOf, loginKinds } from '../../daemon/lib/kinds.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { credentialFromPreset } from '../../daemon/lib/presets/login.ts';
import { credentialHarnessKeys } from '../../daemon/lib/shared/halves.ts';
import { harnessKey } from '../../daemon/lib/shared/harness.ts';
import { filledEnv } from '../support/preset-env.ts';
import { holdsAddress } from '../../contract/index.ts';

/**
 * A TOOL THAT TALKS TO THE MAKER ITSELF (OpenCode, Deepseek's dsh) gets the login's key only while the login stands at its maker: every
 * built-in maker, as Add login makes it and with one address changed. Invented keys; nothing is started.
 */
const GATEWAY = 'https://gateway.example.com/v1';
/** The key variables OpenCode reads; a login of the other makers holds its key under `ANTHROPIC_AUTH_TOKEN` alone, which it does not. */
const READ_BY_OPENCODE = /(?:_API_KEY|AWS_BEARER_TOKEN_BEDROCK)$/u;

type Made = Record<string, any>;
const made = (id: string): Made => {
  const preset = builtInPresets().find(entry => entry.id === id);
  if (preset === undefined) throw new Error(`no preset ${id}`);
  const login = credentialFromPreset(preset, { env: filledEnv(preset) }) as unknown as Made;
  return { ...structuredClone(login), harness: harnessKey(login.harness) };
};
const withAddress = (login: Made, value: string, name = 'ANTHROPIC_BASE_URL'): Made =>
  login.claude === undefined
    ? { ...login, env: { ...login.env, [name]: value } }
    : { ...login, claude: { ...login.claude, env: { ...login.claude.env, [name]: value } } };

const envOf = async (login: Made, tool: string): Promise<Readonly<Record<string, string>>> => {
  const refuse = async (): Promise<never> => {
    throw new Error('must not sign in');
  };
  const kinds = loginKinds({
    files: () => new Map([['x', login as unknown as LoginFile]]),
    clock: { sleep: async () => undefined },
    view: async id => sampleLogin(id),
    check: async id => sampleLogin(id),
    launchStore: async () => ({ kind: 'none' }),
    shareCredential: async () => undefined,
    credentialProblem: async () => undefined,
    startSignIn: refuse,
    signInStatus: refuse,
  });
  // A login is one of three kinds by the variables it holds; the other two do not know it.
  const kind = (['api-key', 'proxy', 'endpoint'] as const).find(key => kindOf(login as unknown as LoginFile) === key);
  if (kind === undefined) throw new Error('not a key login');
  return await kinds[kind].env('x', tool);
};
/** The variables with the login's key in them that OpenCode reads (an empty one, as a gateway's login sets it, is no key). */
const given = async (login: Made): Promise<readonly string[]> =>
  Object.entries(await envOf(login, 'opencode'))
    .filter(([name, value]) => READ_BY_OPENCODE.test(name) && value.includes('${secret:'))
    .map(([name]) => name);

const drives = (id: string, tool: string): boolean => {
  const preset = builtInPresets().find(entry => entry.id === id);
  if (preset === undefined || preset.unavailable !== undefined || preset.cloudCredential !== undefined) return false;
  return credentialHarnessKeys(credentialFromPreset(preset, { env: filledEnv(preset) })).includes(tool);
};
const makers = builtInPresets()
  .map(entry => entry.id)
  .filter(id => drives(id, 'opencode'));

describe('OpenCode starts on a login at its maker’s own address', () => {
  const spent: string[] = [];
  for (const id of makers)
    test(`${id}: at the maker's own address as before, at another address no key it reads`, async () => {
      const own = await given(made(id));
      if (own.length === 0) return;
      spent.push(id);
      // As Add login makes it, the login stands at its maker: the table and the presets say one thing.
      expect(standsAtPresetAddress(made(id) as never)).toBe(true);
      for (const name of ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL', 'OPENAI_API_BASE'])
        for (const value of [
          GATEWAY,
          '${secret:WHERE}',
          'https://name:word@gateway.example.com',
          'http://127.0.0.1:8080',
        ]) {
          const moved = withAddress(made(id), value, name);
          expect(opencodeKeyAnswer(moved as never), `${name}=${value}`).toEqual({ kind: 'other-address' });
          expect(await given(moved), `${name}=${value}`).toEqual([]);
        }
      expect(await given(withAddress(made(id), '', 'OPENAI_BASE_URL'))).toEqual(own);
    });

  test('an address of the maker’s own name is seen for EVERY maker; one of another program never stops OpenCode or dsh', async () => {
    for (const id of spent) {
      const preset = builtInPresets().find(entry => entry.id === id);
      const names = [
        ...(preset?.detect.variables ?? []),
        ...Object.entries({ ...preset?.env, ...preset?.opencode?.env }).flatMap(([name, variable]) =>
          variable.secretName === undefined ? [] : [name, variable.secretName],
        ),
      ];
      expect(names.length, id).toBeGreaterThan(0);
      for (const word of new Set(names.map(name => name.split('_')[0] as string)))
        expect(holdsAddress(`${word}_BASE_URL`, id), `${id} ${word}`).toBe(true);
      for (const [name, value] of [
        ['DATABASE_URL', 'postgres://db.example.com/app'],
        ['DATABASE_URL', '${secret:DATABASE_URL}'],
        ['JIRA_BASE_URL', 'https://jira.example.com'],
      ] as const)
        expect(await given(withAddress(made(id), value, name)), `${id} ${name}`).toEqual(await given(made(id)));
    }
    expect(await envOf(withAddress(made('deepseek'), 'https://jira.example.com', 'JIRA_BASE_URL'), 'dsh')).toEqual({
      DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}',
    });
  });

  test('every maker whose key OpenCode reads was asked (one that drops out must be noticed)', () => {
    expect(spent.length).toBeGreaterThanOrEqual(11);
  });

  test('only the Codex address moved is another address too; a resource of Azure with a long name is its own', async () => {
    const codex = made('openai-api-key');
    expect(await given({ ...codex, codexProvider: { ...codex.codexProvider, baseUrl: GATEWAY } })).toEqual([]);
    const azure = made('azure-openai');
    const named = (name: string): Made => ({ ...azure, env: { ...azure.env, AZURE_OPENAI_RESOURCE: name } });
    expect(await given(named('contoso-ai-platform-prod-westeurope-002'))).toEqual(['AZURE_OPENAI_API_KEY']);
    expect(await given(named('gateway.example.com/'))).toEqual([]);
  });

  test('Amazon’s own hosts are its model hosts alone, not an address somebody rents there', () => {
    const bedrock = made('amazon-bedrock-api-key');
    const at = (address: string) =>
      opencodeKeyAnswer(withAddress(bedrock, address, 'ANTHROPIC_BEDROCK_BASE_URL') as never).kind;
    expect(at('https://bedrock-runtime.us-west-2.amazonaws.com')).toBe('unmapped');
    expect(at('https://bedrock-runtime-fips.us-east-1.amazonaws.com')).toBe('unmapped');
    for (const rented of [
      'https://a1b2c3.execute-api.us-east-1.amazonaws.com/prod',
      'https://internal-gw-1.us-east-1.elb.amazonaws.com',
      'https://bedrock-runtime.us-west-2.amazonaws.com.example.com',
      'https://bedrock-runtime.a.b.amazonaws.com',
      'http://bedrock-runtime.us-west-2.amazonaws.com',
    ])
      expect(at(rented), rented).toBe('other-address');
  });

  test('Amazon’s own names for another address count at Amazon alone, for its models alone', () => {
    const bedrock = made('amazon-bedrock-api-key');
    for (const name of ['AWS_ENDPOINT_URL', 'AWS_ENDPOINT_URL_BEDROCK', 'AWS_ENDPOINT_URL_BEDROCK_RUNTIME']) {
      expect(opencodeKeyAnswer(withAddress(bedrock, GATEWAY, name) as never).kind, name).toBe('other-address');
      expect(holdsAddress(name, 'deepseek'), name).toBe(false);
      expect(holdsAddress(name, undefined), name).toBe(false);
    }
    for (const name of ['AWS_ENDPOINT_URL_S3', 'AWS_ENDPOINT_URL_BEDROCK_AGENT', 'AWS_IGNORE_CONFIGURED_ENDPOINT_URLS'])
      expect(holdsAddress(name, 'amazon-bedrock-api-key'), name).toBe(false);
  });

  test('a key of its own in the opencode half is the person’s choice, at any address', async () => {
    const chosen = { env: { DEEPSEEK_API_KEY: '${secret:MY_OWN_KEY}' } };
    expect(await envOf({ ...withAddress(made('deepseek'), GATEWAY), opencode: chosen }, 'opencode')).toEqual(
      chosen.env,
    );
  });
});

describe('Deepseek’s dsh talks to DeepSeek alone', () => {
  test('at DeepSeek it gets the one key; at another address one sentence', async () => {
    expect(await envOf(made('deepseek'), 'dsh')).toEqual({ DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' });
    await expect(envOf(withAddress(made('deepseek'), GATEWAY), 'dsh')).rejects.toThrow(
      "dsh uses DeepSeek's own address, this login uses another one. To use dsh, add a login at DeepSeek's own address.",
    );
  });
});
