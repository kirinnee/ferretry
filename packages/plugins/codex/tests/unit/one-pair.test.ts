/** What of a profile counts beside a login: every row is a case measured on the real Codex with two listeners of its own. */
import { describe, expect, test } from 'bun:test';
import {
  codexPlaceRule,
  dependsOnStore,
  itemsBeside,
  leftOutBeside,
  pairLines,
  settingsGoingTo,
  withoutKeys,
} from '../../daemon/lib/one-pair.ts';

const PLACE = 'https://gateway.example/v1';
const provider = (more: Record<string, unknown> = {}) => ({
  model_provider: 'gate',
  model_providers: { gate: { name: 'Gate', base_url: PLACE, ...more } },
});

describe('beside a sign-in', () => {
  const left = (settings: Record<string, unknown>, flags?: string[]) =>
    leftOutBeside([{ settings, ...(flags === undefined ? {} : { flags }) }], 'signed-in');

  test('a base address is left out, in the document, in a named profile and as a flag', () => {
    expect(left({ openai_base_url: PLACE, chatgpt_base_url: PLACE, model: 'one' })).toEqual([
      'chatgpt_base_url',
      'openai_base_url',
    ]);
    expect(left({ profiles: { work: { openai_base_url: PLACE, model: 'one' } } })).toEqual([
      'profiles.work.openai_base_url',
    ]);
    expect(left({}, ['-c', `openai_base_url="${PLACE}"`, '--search'])).toEqual(['openai_base_url']);
    expect(left({}, ['-c', `profiles.work={openai_base_url="${PLACE}"}`])).toEqual(['profiles.work']);
    expect(left({}, ['-c', 'profiles.work={model="one"}'])).toEqual([]);
  });

  test.each([{ env_key: 'GATE_KEY' }, { experimental_bearer_token: 'word' }])(
    'a chosen provider that reads a key of its own stays (%j), its base address with it',
    more => {
      expect(left(provider(more))).toEqual([]);
      expect(left({ ...provider(more), chatgpt_base_url: PLACE })).toEqual(['chatgpt_base_url']);
    },
  );

  test('one of its own table that asks for nothing stays: nothing of the sign-in goes there', () => {
    expect(left(provider())).toEqual([]);
    expect(left(provider({ requires_openai_auth: false }))).toEqual([]);
    expect(left({ ...provider(), openai_base_url: PLACE, chatgpt_base_url: PLACE })).toEqual([
      'chatgpt_base_url',
      'openai_base_url',
    ]);
  });

  test.each(['openai', 'ollama', 'lmstudio', 'amazon-bedrock'])('a name Codex brings itself is none (%s)', name => {
    const settings = { model_provider: name, model_providers: { [name]: { name: 'One', base_url: PLACE } } };
    expect(left(settings)).toContain('model_provider');
    expect(left({ model_provider: name })).toEqual(['model_provider']);
  });

  test('a chosen name with no table, or a table with no address, is none', () => {
    expect(left({ model_provider: 'gate' })).toEqual(['model_provider']);
    expect(left({ model_provider: 'gate', model_providers: { gate: { name: 'Gate' } } })).toContain('model_provider');
    expect(left({}, ['-c', `model_providers={gate={base_url="${PLACE}"}}`, '-c', 'model_provider="gate"'])).toContain(
      'model_provider',
    );
  });

  test.each([
    { env_key: 'GATE_KEY', requires_openai_auth: true },
    { requires_openai_auth: true },
    { requires_openai_auth: '"true"' },
    { requires_openai_auth: 'true' },
    { env_key: '' },
    { experimental_bearer_token: ' ' },
  ])('one that takes the account is left out (%j)', more => {
    expect(left(provider(more))).toContain('model_provider');
    expect(left(provider(more))).toContain('model_providers.gate.base_url');
  });

  test('a provider nobody chooses, or one a named profile chooses, is no pair', () => {
    const { model_providers } = provider({ env_key: 'GATE_KEY' });
    expect(left({ model_providers })).toContain('model_providers.gate.env_key');
    expect(left({ ...provider({ env_key: 'GATE_KEY' }), profiles: { a: { model_provider: 'b' } } })).toContain(
      'model_provider',
    );
  });

  test('a flag stands over the document, as Codex reads them', () => {
    expect(left(provider({ env_key: 'GATE_KEY' }), ['-c', 'model_providers.gate.requires_openai_auth=true'])).toContain(
      'model_provider',
    );
  });
});

describe('beside a login with a provider of its own', () => {
  test('the profile’s provider goes with its headers; tables that end up empty go, the rest stays', () => {
    const profile = {
      settings: {
        ...provider({ http_headers: { 'x-one': 'word' } }),
        model: 'one',
        empty: {},
        mcp_servers: { a: { url: PLACE } },
      },
      flags: [
        '-c',
        'model_provider="gate"',
        '--search',
        '-c',
        'model_reasoning_effort="high"',
        '--config=openai_base_url=x',
      ],
    };
    const before = structuredClone(profile);
    const kept = withoutKeys(profile, leftOutBeside([profile], 'own-address'));
    expect<unknown>(kept.settings).toEqual({ model: 'one', empty: {}, mcp_servers: { a: { url: PLACE } } });
    expect(kept.flags?.join(' ')).toBe('--search -c model_reasoning_effort="high"');
    expect(profile).toEqual(before);
  });

  test('flags with nothing to take out are kept word for word', () => {
    const flags = ['-c', 'model="one"', '--search'];
    expect<unknown>(withoutKeys({ settings: { openai_base_url: PLACE }, flags }, ['openai_base_url'])).toEqual({
      settings: {},
      flags,
    });
    expect<unknown>(withoutKeys({ settings: { model: 'one' } }, ['openai_base_url'])).toEqual({
      settings: { model: 'one' },
    });
  });
});

test('beside a login with a key and no provider everything counts', () => {
  expect(leftOutBeside([{ settings: provider() }], 'open')).toEqual([]);
});

test('what a login of variables is', () => {
  const place = (env: Record<string, string>, hasProvider = false) => codexPlaceRule.place({ env, hasProvider });
  expect(place({ OPENAI_API_KEY: 'word' })).toBe('open');
  expect(place({ OPENAI_API_KEY: 'word' }, true)).toBe('own-address');
  expect(place({ OPENAI_API_KEY: ' ', GITHUB_TOKEN: 'word' })).toBe('signed-in');
  const codex = { env: {} };
  expect(codexPlaceRule.half({ kind: 'templates', id: 'one', harness: 'codex', codex } as never)).toBe(codex as never);
});

test('a launch on a login that names its address goes there and nowhere else', () => {
  const items = new Map([['work', { settings: { openai_base_url: PLACE, model: 'one' } }]]);
  expect([...itemsBeside(items, { place: 'own-address', address: 'https://login.example' }).values()]).toEqual([
    { settings: { model: 'one' } },
    { settings: { openai_base_url: 'https://login.example' } },
  ]);
  expect([...itemsBeside(items, { place: 'open' })]).toEqual([...items]);
});

test('the lines a home keeps a record of', () => {
  expect(pairLines({ ...provider(), openai_base_url: PLACE, model: 'one' })).toEqual({
    model_provider: 'gate',
    'model_providers.gate.name': 'Gate',
    'model_providers.gate.base_url': PLACE,
    openai_base_url: PLACE,
  });
  expect(pairLines(settingsGoingTo(PLACE))).toEqual({ openai_base_url: PLACE });
});

describe('shapes of a provider that read as a pair and are none', () => {
  const keyed = {
    model_provider: 'gate',
    model_providers: { gate: { name: 'Gate', base_url: PLACE, env_key: 'GATE_KEY' } },
  };
  const all = [
    'model_provider',
    'model_providers.gate.base_url',
    'model_providers.gate.env_key',
    'model_providers.gate.name',
  ];

  test.each([
    [
      'a whole provider',
      `model_providers.gate={base_url="${PLACE}",requires_openai_auth=true}`,
      'model_providers.gate',
    ],
    ['all providers', `model_providers = {gate={base_url="${PLACE}"}}`, 'model_providers'],
    ['a quoted name', 'model_providers."gate".env_key="OTHER"', undefined],
    [
      'the account asked for, with a comment',
      'model_providers.gate.requires_openai_auth=true # yes',
      'model_providers.gate.requires_openai_auth',
    ],
  ])('%s in a flag', (_what, word, key) => {
    const item = { settings: keyed, flags: ['-c', word] };
    const left = leftOutBeside([item], 'signed-in');
    expect(left).toEqual([...all, ...(key === undefined ? [] : [key])].toSorted());
    expect<unknown>(withoutKeys(item, left)).toEqual({ settings: {}, flags: [] });
  });

  test('a flag that says no more of the account than the document keeps the pair', () => {
    const flags = [
      '-c',
      'model_providers.gate.requires_openai_auth=false',
      '-c',
      'model_providers.gate.env_key="OTHER"',
    ];
    expect(leftOutBeside([{ settings: keyed, flags }], 'signed-in')).toEqual([]);
  });

  test('a named profile with dots in its name', () => {
    const settings = {
      profile: 'a.b',
      profiles: { 'a.b': { openai_base_url: PLACE, model_provider: 'gate', model: 'one' } },
    };
    expect(leftOutBeside([{ settings }], 'signed-in')).toEqual([
      'profiles.a.b.model_provider',
      'profiles.a.b.openai_base_url',
    ]);
    expect<unknown>(withoutKeys({ settings }, leftOutBeside([{ settings }], 'signed-in'))).toEqual({
      settings: { profile: 'a.b', profiles: { 'a.b': { model: 'one' } } },
    });
    const flags = ['-c', `profiles.a.b.chatgpt_base_url="${PLACE}"`];
    expect(leftOutBeside([{ settings: {}, flags }], 'own-address')).toEqual(['profiles.a.b.chatgpt_base_url']);
  });
});

test('a store nobody can read takes nothing out; whether it matters is what would leave beside an account', () => {
  const address = [{ settings: { openai_base_url: PLACE } }];
  expect(leftOutBeside(address, 'unclear')).toEqual([]);
  expect(leftOutBeside(address, 'nobody')).toEqual(['openai_base_url']);
  expect(dependsOnStore(address)).toBe(true);
  expect(dependsOnStore([{ settings: provider() }])).toBe(false);
  expect(dependsOnStore([{ settings: { model: 'one' } }])).toBe(false);
});
