/**
 * The press that sets up a tool nobody typed an address for: what it writes, what it refuses, and what the Test of that one tool asks.
 * Built-in makers, logins as Add login makes them, invented keys and addresses; nothing is sent.
 */
import { describe, expect, test } from 'bun:test';
import {
  ADDRESS_VARIABLE,
  type AddressedHalf,
  type HalfChoice,
  halfSetUp,
  LoginChangeSchema,
  type LoginFile,
  LoginFileSchema,
  namedAfterMaker,
  newKeyName,
  restingHalves,
  restingParts,
} from '../../contract/index.ts';
import { deriveLoginChange, LoginChangeRefusal } from '../../daemon/lib/changes/derive.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { presetHalfAddress } from '../../daemon/lib/presets/half-address.ts';
import { credentialFromPreset } from '../../daemon/lib/presets/login.ts';
import { halfAlone } from '../../daemon/lib/provider-probe/half-alone.ts';
import { planProviderProbe } from '../../daemon/lib/provider-probe/plan.ts';
import { credentialOf } from '../../daemon/lib/shared/credential.ts';
import { harnessKey } from '../../daemon/lib/shared/harness.ts';
import { filledEnv } from '../support/preset-env.ts';

// biome-ignore lint/suspicious/noExplicitAny: a login file as a person would edit it
type File = Record<string, any>;
const GATEWAY = 'https://gateway.example.com/anthropic';
const OWN = '${secret:MY_OWN_KEY}';

const presetOf = (id: string) => {
  const preset = builtInPresets().find(entry => entry.id === id);
  if (preset === undefined) throw new Error(`no preset ${id}`);
  return preset;
};
const made = (id: string): File => {
  const login = credentialFromPreset(presetOf(id), { env: filledEnv(presetOf(id)) });
  return { ...structuredClone(login), harness: harnessKey(login.harness) };
};
/** A login whose Claude Code went to a gateway afterwards: every other tool rests. */
const moved = (id: string): File => {
  const file = made(id);
  return { ...file, claude: { ...file.claude, env: { ...file.claude.env, ANTHROPIC_BASE_URL: GATEWAY } } };
};
const partOf = (file: File, half: AddressedHalf) => {
  const part = restingParts(file, presetHalfAddress(presetOf(file.preset))).find(each => each.half === half);
  if (part === undefined) throw new Error(`${half} does not rest`);
  return part;
};
const setUp = (file: File, half: AddressedHalf, choice: HalfChoice, users: readonly string[] = []) => {
  const change = LoginChangeSchema.parse({ kind: 'login.half', id: 'one', half, choice });
  if (change.kind !== 'login.half') throw new Error('another change');
  const edit = deriveLoginChange(new Map([['one', LoginFileSchema.parse(file)]]), change, {
    machineName: 'this machine',
    presets: builtInPresets(),
    usedBy: () => users,
  });
  expect(edit.writes).toHaveLength(1);
  const [write] = edit.writes;
  if (write === undefined || 'remove' in write) throw new Error('no patch');
  return { edit, patch: write.patch, after: { ...file, ...write.patch } as File };
};
const refused = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    if (error instanceof LoginChangeRefusal) return error.message;
    throw error;
  }
  throw new Error('expected a refusal');
};
const FALLEN: readonly (readonly [string, AddressedHalf])[] = [
  ['deepseek', 'codex'],
  ['kimi', 'codex'],
  ['minimax', 'codex'],
  ['openrouter', 'codex'],
  ['zai-glm', 'copilot'],
];
const HOST: Readonly<Record<string, string>> = {
  deepseek: 'api.deepseek.com',
  kimi: 'api.moonshot.ai',
  minimax: 'api.minimax.io',
  openrouter: 'openrouter.ai',
  'zai-glm': 'api.z.ai',
};

describe('setting up one tool', () => {
  for (const [id, half] of FALLEN) {
    test(`${id}, ${half}: a key of its own at the maker; one write, of this part alone`, () => {
      const file = moved(id);
      const part = partOf(file, half);
      expect(part.place).toBe(HOST[id] as string);
      const { edit, patch, after } = setUp(file, half, { secret: 'MY_OWN_KEY' as never });
      expect(Object.keys(patch)).toEqual([half]);
      expect(restingHalves(after)).toEqual([]);
      const text = JSON.stringify(patch);
      expect(text).toContain(OWN);
      for (const key of part.keys) expect(text).not.toContain(`{secret:${key}}`);
      expect(text).toContain(HOST[id] as string);
      expect(edit.consequences).toEqual([
        `${part.tool} will send MY_OWN_KEY to ${HOST[id]}. The rest of this login stays as it is.`,
      ]);
    });

    test(`${id}, ${half}: the same key at another address; the key's name stays`, () => {
      const file = moved(id);
      const part = partOf(file, half);
      const { edit, patch, after } = setUp(
        file,
        half,
        { address: ' https://gateway.example.com/v1 ', keys: part.keys },
        ['one-codex'],
      );
      expect(Object.keys(patch)).toEqual([half]);
      expect(restingHalves(after)).toEqual([]);
      expect(JSON.stringify(patch)).toContain('"https://gateway.example.com/v1"');
      expect(JSON.stringify(patch)).not.toContain(HOST[id] as string);
      expect(edit.consequences).toEqual([
        `${part.tool} will send ${part.keys.join(', ')} to gateway.example.com. The rest of this login stays as it is.`,
        'one-codex: running ferrets keep the old key until they are restarted.',
      ]);
    });

    test(`${id}, ${half}: what would only rest again is refused with the same sentence`, () => {
      const file = moved(id);
      const part = partOf(file, half);
      const own = `https://${HOST[id]}/v1`;
      expect(refused(() => setUp(file, half, { address: own, keys: part.keys }))).toBe(
        `That is ${part.maker}'s own address, and this key belongs to another one. Choose "At ${part.maker}, with a key of its own".`,
      );
      for (const secret of part.keys) expect(refused(() => setUp(file, half, { secret }))).toBe(part.sentence);
    });
  }

  test('an address that is no whole https address, or holds a secret, is refused', () => {
    const file = moved('deepseek');
    const { keys } = partOf(file, 'codex');
    for (const address of [
      'gateway.example.com',
      'http://gateway.example.com/v1',
      'https://{RESOURCE}.example.com',
      '${secret:WHERE}',
      'https://${secret:WHERE}/v1',
    ])
      expect(
        refused(() => setUp(file, 'codex', { address, keys })),
        address,
      ).toContain('beginning with https://');
    for (const address of [
      'https://name:word-12345@gateway.example.com/v1',
      'https://gateway.example.com/v1?api_key=made-up-words-for-a-key',
    ])
      expect(
        refused(() => setUp(file, 'codex', { address, keys })),
        address,
      ).toContain('login file');
    expect(setUp(file, 'codex', { address: 'http://127.0.0.1:8080/v1', keys }).edit.writes).toHaveLength(1);
  });

  test('a tool that has its key, a tool the login does not have, and a login that changed since are refused', () => {
    expect(refused(() => setUp(made('deepseek'), 'codex', { secret: 'MY_OWN_KEY' as never }))).toContain(
      'nothing to set up',
    );
    expect(refused(() => setUp(moved('deepseek'), 'copilot', { secret: 'MY_OWN_KEY' as never }))).toContain(
      'nothing to set up',
    );
    expect(
      refused(() =>
        setUp(moved('deepseek'), 'codex', { address: 'https://gateway.example.com/v1', keys: ['OLD_KEY' as never] }),
      ),
    ).toContain('changed since you looked');
  });

  test('a tool with no address written goes to the maker with a key of its own; its shared key at a new address would cost another its key', () => {
    const file = made('deepseek');
    const { ANTHROPIC_BASE_URL: _address, ...env } = file.claude.env;
    const bare = { ...file, claude: { ...file.claude, env } };
    const part = partOf(bare, 'claude');
    expect(part.place).toBe('api.deepseek.com');
    const { after } = setUp(bare, 'claude', { secret: 'MY_OWN_KEY' as never });
    expect(after.claude.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
      ANTHROPIC_AUTH_TOKEN: OWN,
    });
    expect(refused(() => setUp(bare, 'claude', { address: GATEWAY, keys: part.keys }))).toBe(
      'Then Codex would get no key, because it shares this one. Give Claude Code a key of its own instead.',
    );
  });

  test('a cloud’s switch: an address changes nothing, a key of its own does', () => {
    const key = '${secret:AWS_BEARER_TOKEN_BEDROCK}';
    const file: File = {
      harness: 'claude-code',
      store: 'environment',
      preset: 'amazon-bedrock-api-key',
      claude: { env: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-west-2', AWS_BEARER_TOKEN_BEDROCK: key } },
      codex: { env: { OPENAI_API_KEY: key, OPENAI_BASE_URL: 'https://gateway.example.com/v1' } },
    };
    const part = partOf(file, 'claude');
    expect(part.place).toBe(part.maker);
    expect(refused(() => setUp(file, 'claude', { address: GATEWAY, keys: part.keys }))).toContain('by a switch');
    const { after } = setUp(file, 'claude', { secret: 'MY_OWN_KEY' as never });
    expect(after.claude.env).toEqual({
      CLAUDE_CODE_USE_BEDROCK: '1',
      AWS_REGION: 'us-west-2',
      AWS_BEARER_TOKEN_BEDROCK: OWN,
    });
  });
});

test('a new key gets the first free number behind the name of the shared one, never a number behind a number', () => {
  expect(newKeyName('DEEPSEEK_API_KEY', new Set())).toBe('DEEPSEEK_API_KEY_2');
  expect(newKeyName('DEEPSEEK_API_KEY', new Set(['DEEPSEEK_API_KEY_2']))).toBe('DEEPSEEK_API_KEY_3');
  expect(newKeyName('DEEPSEEK_API_KEY_2', new Set(['DEEPSEEK_API_KEY', 'DEEPSEEK_API_KEY_2']))).toBe(
    'DEEPSEEK_API_KEY_3',
  );
});

test('a saved key is offered for a maker by its first word, a maker without a word of its own by its name', () => {
  const named = (preset: string | undefined, ...names: string[]) => names.filter(name => namedAfterMaker(name, preset));
  const all = [
    'DEEPSEEK_API_KEY_2',
    'MOONSHOT_API_KEY',
    'GITHUB_TOKEN',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'MY_DEEPSEEK_KEY',
  ];
  expect(named('deepseek', ...all)).toEqual(['DEEPSEEK_API_KEY_2']);
  // Behind a tool's word stands the maker's: never the key of the tool's own maker, nor of another one.
  expect(named('microsoft-foundry-api-key', 'ANTHROPIC_FOUNDRY_API_KEY', 'AZURE_KEY', ...all)).toEqual([
    'ANTHROPIC_FOUNDRY_API_KEY',
    'AZURE_KEY',
  ]);
  expect(named('kimi', ...all)).toEqual(['MOONSHOT_API_KEY']);
  expect(named('openai-api-key', ...all)).toEqual(['OPENAI_API_KEY']);
  expect(named('anthropic-api-key', ...all)).toEqual(['ANTHROPIC_API_KEY']);
  expect(named(undefined, ...all)).toEqual([]);
});

describe('the Test of one tool', () => {
  const planOf = (file: File, half: AddressedHalf) => {
    const preset = presetOf(file.preset);
    const alone = halfAlone(credentialOf(LoginFileSchema.parse(file) as LoginFile), half, preset);
    if (alone === undefined || typeof alone === 'string') throw new Error(alone ?? 'no such part');
    return planProviderProbe(preset, alone);
  };

  test('asks the maker with the tool’s own key, and never with the key that went to the gateway', () => {
    for (const [id, half] of FALLEN) {
      const { after } = setUp(moved(id), half, { secret: 'MY_OWN_KEY' as never });
      const plan = planOf(after, half);
      expect(plan, `${id} ${half}`).toMatchObject({ kind: 'authorized', secretName: 'MY_OWN_KEY' });
      // Claude Code's own part, at the gateway, is not asked at the maker.
      expect(planOf(after, 'claude'), id).toMatchObject({ code: 'not_testable' });
    }
  });

  test('at another address it asks nobody, and a key on top of another tool is not in it', () => {
    const file = moved('deepseek');
    const { after } = setUp(file, 'codex', {
      address: 'https://gateway.example.com/v1',
      keys: partOf(file, 'codex').keys,
    });
    expect(planOf(after, 'codex')).toMatchObject({ code: 'not_testable' });
    const zai = made('zai-glm');
    const flat: File = {
      ...zai,
      claude: undefined,
      codex: undefined,
      env: { ...zai.claude.env, ANTHROPIC_BASE_URL: GATEWAY, GITHUB_TOKEN: '${secret:GITHUB_TOKEN}', TZ: 'UTC' },
    };
    const set = setUp(JSON.parse(JSON.stringify(flat)), 'copilot', { secret: 'MY_OWN_KEY' as never }).after;
    expect(planOf(set, 'copilot')).toMatchObject({ kind: 'authorized', secretName: 'MY_OWN_KEY', hosts: ['api.z.ai'] });
    const alone = halfAlone(credentialOf(LoginFileSchema.parse(set)), 'copilot', presetOf('zai-glm')) as {
      env: object;
    };
    expect(alone.env).toMatchObject({ TZ: 'UTC' });
    expect(JSON.stringify(alone)).not.toContain('GITHUB_TOKEN');
    expect(JSON.stringify(alone)).not.toContain('gateway.example.com');
    expect(JSON.stringify(alone)).not.toContain('ZAI_API_KEY}');
  });

  test('an address on top that the tool goes to: nobody is asked at the maker, plain or hidden', () => {
    const rows = [...FALLEN.map(([id]) => [id, 'claude'] as const), ['zai-glm', 'copilot'] as const];
    for (const [id, half] of rows)
      for (const address of [GATEWAY, '${secret:WHERE}']) {
        const file = made(id);
        const { [ADDRESS_VARIABLE[half]]: _own, ...env } = file[half].env;
        const top = { ...file.env, [ADDRESS_VARIABLE[half]]: address };
        expect(
          planOf({ ...file, env: top, [half]: { ...file[half], env } }, half),
          `${id} ${half} ${address}`,
        ).toMatchObject({
          code: 'not_testable',
        });
        // As it was made it is asked at the maker: the row can tell the two apart.
        expect(planOf(file, half), `${id} ${half}`).toMatchObject({ kind: 'authorized' });
      }
  });

  test('without a preset there is no Test to name the key for: the part is what the tool is given', () => {
    const alone = halfAlone(credentialOf(LoginFileSchema.parse(made('deepseek'))), 'claude', undefined) as {
      env: object;
    };
    expect(alone.env).toMatchObject(made('deepseek').claude.env);
  });

  test('a maker whose address for the tool nobody knows: the person is sent to the file', () => {
    const file = made('deepseek');
    const { ANTHROPIC_BASE_URL: _address, ...env } = file.claude.env;
    const bare = { ...file, claude: { ...file.claude, env } };
    expect(halfSetUp(bare as never, 'claude', { secret: 'MY_OWN_KEY' as never }, () => undefined)).toContain(
      "does not know DeepSeek's own address for Claude Code",
    );
  });

  test('a login without that part has no Test of it', () => {
    expect(
      halfAlone(credentialOf(LoginFileSchema.parse(made('deepseek'))), 'copilot', presetOf('deepseek')),
    ).toBeUndefined();
  });
});
