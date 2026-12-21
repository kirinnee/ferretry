import { describe, expect, test } from 'bun:test';
import {
  address,
  command,
  fakeKey,
  idOf,
  KEY,
  OWNER,
  profile,
  refusalOf,
  refused,
  repoServer,
  world,
} from './support.ts';
import { checkIdOfItem } from '../../../contract/index.ts';
import { SessionMcpRefusal } from '../../../daemon/lib/session/service.ts';

const KEYED = () => repoServer(command('acme', { ACME_TOKEN: KEY, LOG_LEVEL: 'debug' }));
const SECRET = 'MCPKEY_ACME_ACME_TOKEN';

describe('the list of servers that can be adopted', () => {
  test('shows the full command and arguments, a key by its name alone', async () => {
    // Arrange
    const { service } = world({ servers: [KEYED()], profiles: [profile('default')] });

    // Act
    const actual = await service.list();

    // Assert
    expect(actual.candidates).toHaveLength(1);
    expect(actual.candidates[0]).toMatchObject({
      name: 'acme',
      from: 'repo',
      file: '/work/app/.mcp.json',
      repo: 'app',
      command: 'npx',
      args: ['acme-server'],
      env: [{ name: 'ACME_TOKEN' }, { name: 'LOG_LEVEL', value: 'debug' }],
      headers: [],
      everywhere: false,
      profiles: [],
    });
    expect(actual.profiles).toEqual(['default']);
    expect(actual.problems).toEqual(['/work/app/.codex/config.toml: not read']);
    expect(JSON.stringify(actual)).not.toContain(KEY);
  });

  test('a server an item already is says where it is carried, and the item is listed too', async () => {
    const { service, state } = world({ servers: [KEYED()], profiles: [profile('default', ['mcp/mine'])] });
    state.items.set('mine', { command: 'npx', args: ['acme-server'], everywhere: true });

    const actual = await service.list();

    expect(actual.candidates.map(row => [row.name, row.from, row.everywhere, row.profiles])).toEqual([
      ['acme', 'repo', true, ['default']],
      ['mine', 'added', true, ['default']],
    ]);
  });

  test('address servers are shown by their address, and matched to the item that is the same one', async () => {
    const { service, state } = world({ servers: [repoServer(address('web', 'https://mcp.example.test/mcp'))] });
    state.items.set('mine', { url: 'https://mcp.example.test/mcp' });

    const actual = (await service.list()).candidates;

    expect(actual.map(row => [row.name, row.url])).toEqual([
      ['web', 'https://mcp.example.test/mcp'],
      ['mine', 'https://mcp.example.test/mcp'],
    ]);
  });

  test('says why one cannot be added: not trusted yet, or too long to show in full', async () => {
    const long = repoServer(command('long', {}, ['word-'.repeat(1800)]));
    const many = repoServer(
      command(
        'many',
        {},
        Array.from({ length: 300 }, () => 'a'),
      ),
    );
    const { service } = world({
      servers: [repoServer(command('new'), { untrusted: true }), long, many],
    });

    const actual = (await service.list()).candidates.map(row => row.blocked);

    expect(actual).toEqual([
      'Not trusted yet. Open a ferret in app and approve new there.',
      'It is too long to show in full, so it is not added.',
      'It is too long to show in full, so it is not added.',
    ]);
  });
});

describe('adopting a server into every ferret', () => {
  test('files the key, writes the item with its name, and answers names only', async () => {
    const { service, state } = world({ servers: [KEYED()] });
    const id = await idOf(service, 'acme');

    const actual = await service.adopt({ id, layer: 'global' }, OWNER);

    expect(actual).toEqual({
      name: 'acme',
      layer: 'global',
      profiles: [],
      secrets: [SECRET],
      unchanged: false,
      held: [],
      check: checkIdOfItem(await idOf(service, 'acme', 'added')),
    });
    expect(state.secrets.get(SECRET)).toBe(KEY);
    expect(state.writes).toEqual([
      {
        name: 'acme',
        create: true,
        patch: {
          command: 'npx',
          args: ['acme-server'],
          env: { ACME_TOKEN: `\${secret:${SECRET}}`, LOG_LEVEL: 'debug' },
          everywhere: true,
        },
      },
    ]);
    expect(JSON.stringify([actual, state.writes])).not.toContain(KEY);
  });

  test('a second time changes nothing', async () => {
    const { service, state } = world({ servers: [KEYED()] });
    await service.adopt({ id: await idOf(service, 'acme'), layer: 'global' }, OWNER);

    const actual = await service.adopt({ id: await idOf(service, 'acme'), layer: 'global' }, OWNER);

    expect(actual.unchanged).toBe(true);
    expect(actual.secrets).toEqual([SECRET]);
    expect(state.writes).toHaveLength(1);
    expect(state.secrets.size).toBe(1);
  });

  test('a file edited after the person looked is refused, and nothing is filed or written', async () => {
    const { service, state } = world({ servers: [KEYED()] });
    const id = await idOf(service, 'acme');
    state.servers[0] = repoServer(command('acme', { ACME_TOKEN: KEY }, ['something-else']));

    const actual = await refusalOf(service.adopt({ id, layer: 'global' }, OWNER));

    expect([actual.code, actual.message]).toEqual([
      'mcp_adopt_changed',
      'This changed since you looked. Read the list again.',
    ]);
    expect(state.secrets.size).toBe(0);
    expect(state.writes).toEqual([]);
  });

  test('a path that came or went since the person looked asks again', async () => {
    const { service, state } = world({ servers: [repoServer(command('acme', { DATA: '/srv/shared-data' }))] });
    const id = await idOf(service, 'acme');
    state.paths.add('/srv/shared-data');

    const actual = await refusalOf(service.adopt({ id, layer: 'global' }, OWNER));
    await service.adopt({ id: await idOf(service, 'acme'), layer: 'global' }, OWNER);

    expect(actual.code).toBe('mcp_adopt_changed');
    expect(state.writes[0]?.patch.env).toEqual({ DATA: '/srv/shared-data' });
    expect(state.secrets.size).toBe(0);
  });

  test('a store that cannot file a value is said by the secret’s name, never the store’s own words', async () => {
    const { service, state } = world({ servers: [KEYED()] });
    state.secretFails = new Error(`could not write ${KEY}`);

    const actual = await refusalOf(service.adopt({ id: await idOf(service, 'acme'), layer: 'global' }, OWNER));

    expect([actual.code, actual.message]).toEqual(['mcp_adopt_secrets', `The secret ${SECRET} could not be saved.`]);
    expect(state.writes).toEqual([]);
  });

  test('a server from a tool’s own setup goes into the picked profile and nowhere else', async () => {
    const { service, state } = world({
      servers: [{ from: 'host', name: 'acme', file: '~/.claude.json', declaration: command('acme') }],
      profiles: [profile('default'), profile('claude'), profile('work')],
    });

    const actual = await service.adopt(
      { id: await idOf(service, 'acme', 'host'), layer: 'personal', profiles: ['work'] },
      OWNER,
    );

    expect(actual.profiles).toEqual(['work']);
    expect(state.layered).toEqual([{ profile: 'work', layer: 'mcp/acme' }]);
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0]?.patch).not.toHaveProperty('everywhere');
  });

  test('a blocked row is refused with its reason, and a caller nobody can place writes nothing', async () => {
    const { service, state } = world({ servers: [repoServer(command('new'), { untrusted: true }), KEYED()] });

    const blocked = await refusalOf(service.adopt({ id: await idOf(service, 'new'), layer: 'global' }, OWNER));
    const nobody = await refusalOf(service.adopt({ id: await idOf(service, 'acme'), layer: 'global' }, undefined));

    expect(blocked.code).toBe('mcp_adopt_blocked');
    expect(nobody.code).toBe('mcp_profile_refused');
    expect(state.writes).toEqual([]);
  });

  test.each([
    ['step-up-required', 'passkey'],
    ['device-not-granted', 'may not add secrets'],
  ])('a caller refused secrets (%s) files and writes nothing', async (refusal, words) => {
    const { service, state } = world({ servers: [KEYED()] });

    const actual = await refusalOf(
      service.adopt({ id: await idOf(service, 'acme'), layer: 'global' }, refused(refusal)),
    );

    expect(actual.code).toBe('mcp_adopt_secrets');
    expect(actual.message).toContain(words);
    expect(state.secrets.size).toBe(0);
    expect(state.writes).toEqual([]);
  });

  test('a secret held under the name with another value stays, and another name is asked for', async () => {
    const both = repoServer(command('acme', { FIRST_TOKEN: KEY, SECOND_TOKEN: fakeKey('b') }));
    const { service, state } = world({ servers: [both] });
    state.secrets.set('MCPKEY_ACME_SECOND_TOKEN', 'somebody else’s');

    const actual = await refusalOf(service.adopt({ id: await idOf(service, 'acme'), layer: 'global' }, OWNER));
    const other = await service.adopt({ id: await idOf(service, 'acme'), layer: 'global', name: 'acme-two' }, OWNER);

    expect(actual.code).toBe('mcp_secret_taken');
    expect(actual.message).toContain('MCPKEY_ACME_SECOND_TOKEN already exists');
    expect(state.secrets.get('MCPKEY_ACME_SECOND_TOKEN')).toBe('somebody else’s');
    expect(state.secrets.has('MCPKEY_ACME_FIRST_TOKEN')).toBe(false);
    expect(other.secrets).toEqual(['MCPKEY_ACME_TWO_FIRST_TOKEN', 'MCPKEY_ACME_TWO_SECOND_TOKEN']);
  });

  test('a secret an earlier try filed with this value is used again', async () => {
    const { service, state } = world({ servers: [KEYED()] });
    state.secrets.set(SECRET, KEY);

    const actual = await service.adopt({ id: await idOf(service, 'acme'), layer: 'global' }, OWNER);

    expect(actual.secrets).toEqual([SECRET]);
    expect(state.writes).toHaveLength(1);
  });

  test.each([
    ['refused', { kind: 'refused', reason: 'invalid', issues: [{ path: 'env', message: 'no' }] }, 'mcp_item_refused'],
    ['a conflict', { kind: 'conflict', etag: 'x' }, 'mcp_adopt_changed'],
  ] as const)('when the write is %s the new secrets are removed again', async (_case, outcome, code) => {
    const { service, state } = world({ servers: [KEYED()] });
    state.outcomes = [outcome as never];

    const actual = await refusalOf(service.adopt({ id: await idOf(service, 'acme'), layer: 'global' }, OWNER));

    expect(actual.code).toBe(code);
    expect(state.secrets.size).toBe(0);
  });

  test('when the write throws the new secrets are removed again', async () => {
    const { service, state } = world({ servers: [KEYED()] });
    state.outcomes = [new Error('disk full')];
    const id = await idOf(service, 'acme');

    await expect(service.adopt({ id, layer: 'global' }, OWNER)).rejects.toThrow('disk full');

    expect(state.secrets.size).toBe(0);
  });

  test('a write held for the owner says so and keeps the secrets; a second try says it still waits', async () => {
    const { service, state } = world({ servers: [KEYED()] });
    state.outcomes = [{ kind: 'held', etag: 'h', sentences: ['It waits for you.'] } as never];

    const first = await service.adopt({ id: await idOf(service, 'acme'), layer: 'global' }, OWNER);
    state.waiting = ['It waits for you.'];
    const again = await service.adopt({ id: await idOf(service, 'acme'), layer: 'global' }, OWNER);

    expect([first.held, first.secrets]).toEqual([['It waits for you.'], [SECRET]]);
    expect(state.secrets.has(SECRET)).toBe(true);
    expect([again.held, again.unchanged]).toEqual([['It waits for you.'], true]);
    expect(state.writes).toHaveLength(1);
  });

  test('a name a server cannot have asks for another, and a taken name is refused', async () => {
    const { service, state } = world({ servers: [repoServer(command('My Server'))] });
    const id = await idOf(service, 'My Server');

    const unusable = await refusalOf(service.adopt({ id, layer: 'global' }, OWNER));
    state.items.set('mine', { command: 'other' });
    const taken = await refusalOf(service.adopt({ id, layer: 'global', name: 'mine' }, OWNER));

    expect(unusable.code).toBe('mcp_name_unusable');
    expect(taken.code).toBe('mcp_name_taken');
    expect(state.writes).toEqual([]);
  });

  test('a name held by the same address with a / at the end is another server, so nothing is written', async () => {
    const { service, state } = world({ servers: [repoServer(address('web', 'https://mcp.example.test/mcp'))] });
    state.items.set('web', { url: 'https://mcp.example.test/mcp/', everywhere: true });

    const taken = await refusalOf(service.adopt({ id: await idOf(service, 'web'), layer: 'global' }, OWNER));

    expect(taken.code).toBe('mcp_name_taken');
    expect(state.writes).toEqual([]);
  });

  test.each([
    ['its address asks for a sign-in', 'oauth', {}, { auth: 'oauth' }],
    ['the file names a client', 'open', { oauth: { clientId: 'c1' } }, { auth: 'oauth', oauth: { clientId: 'c1' } }],
    ['it asks for nothing', 'open', {}, {}],
  ] as const)('an address server is written for signing in when %s', async (_case, challenge, extra, expected) => {
    const { service, state } = world({
      servers: [repoServer(address('web', 'https://mcp.example.test/mcp', extra))],
    });
    state.challenge = challenge;

    await service.adopt({ id: await idOf(service, 'web'), layer: 'global' }, OWNER);

    expect(state.writes[0]?.patch).toEqual({ url: 'https://mcp.example.test/mcp', ...expected, everywhere: true });
  });

  test('a server written inside a runtime is adopted the same way', async () => {
    const { service, state } = world({
      servers: [{ from: 'ferret', name: 'acme', file: '/home/x/.claude.json', declaration: command('acme') }],
    });

    await service.adopt({ id: await idOf(service, 'acme', 'ferret'), layer: 'global' }, OWNER);

    expect(state.items.has('acme')).toBe(true);
  });
});

describe('adopting a server into picked profiles', () => {
  const PROFILES = () => [profile('default'), profile('work')];

  test('writes the item and adds it to each picked profile, once', async () => {
    const { service, state } = world({ servers: [KEYED()], profiles: PROFILES() });
    const id = await idOf(service, 'acme');

    const actual = await service.adopt({ id, layer: 'personal', profiles: ['work', 'work'] }, OWNER);

    expect(actual).toMatchObject({ layer: 'personal', profiles: ['work'], unchanged: false });
    expect(state.layered).toEqual([{ profile: 'work', layer: 'mcp/acme' }]);
    expect(state.writes[0]?.patch).not.toHaveProperty('everywhere');
  });

  test('a profile that has it already is left alone', async () => {
    const { service, state } = world({ servers: [], profiles: [profile('default', ['mcp/mine'])] });
    state.items.set('mine', { command: 'npx' });

    const actual = await service.adopt(
      { id: await idOf(service, 'mine', 'added'), layer: 'personal', profiles: ['default'] },
      OWNER,
    );

    expect(actual).toMatchObject({ profiles: ['default'], unchanged: true });
    expect(state.layered).toEqual([]);
  });

  test('asks for a profile, and refuses one that is not there', async () => {
    const { service, state } = world({ servers: [KEYED()], profiles: PROFILES() });
    const id = await idOf(service, 'acme');

    const none = await refusalOf(service.adopt({ id, layer: 'personal' }, OWNER));
    const unknown = await refusalOf(service.adopt({ id, layer: 'personal', profiles: ['gone'] }, OWNER));

    expect([none.code, unknown.code]).toEqual(['mcp_profile_needed', 'mcp_profile_unknown']);
    expect(state.writes).toEqual([]);
  });

  test('when no profile takes it, the new item and its secrets are taken back', async () => {
    const { service, state } = world({ servers: [KEYED()], profiles: PROFILES() });
    state.layerFails.set('work', new SessionMcpRefusal(409, 'mcp_profile_changed', 'The profile moved.'));

    const actual = await refusalOf(
      service.adopt({ id: await idOf(service, 'acme'), layer: 'personal', profiles: ['work'] }, OWNER),
    );

    expect(actual.message).toBe('The profile moved.');
    expect(state.removedItems).toEqual(['acme']);
    expect(state.items.size).toBe(0);
    expect(state.secrets.size).toBe(0);
  });

  test('an item that could not be taken back keeps its secrets', async () => {
    const { service, state } = world({ servers: [KEYED()], profiles: PROFILES() });
    state.layerFails.set('work', new SessionMcpRefusal(409, 'mcp_profile_changed', 'The profile moved.'));
    state.removeItem = false;

    await refusalOf(service.adopt({ id: await idOf(service, 'acme'), layer: 'personal', profiles: ['work'] }, OWNER));

    expect(state.secrets.size).toBe(1);
  });

  test('when a later profile refuses, it says which ones have it', async () => {
    const { service, state } = world({ servers: [KEYED()], profiles: PROFILES() });
    state.layerFails.set('work', new SessionMcpRefusal(409, 'mcp_profile_changed', 'The profile moved.'));

    const actual = await refusalOf(
      service.adopt({ id: await idOf(service, 'acme'), layer: 'personal', profiles: ['default', 'work'] }, OWNER),
    );

    expect(actual.message).toBe('“acme” is added to default, but not to work: The profile moved.');
    expect(state.items.has('acme')).toBe(true);
  });

  test('an item added before that no profile takes stays, and says so', async () => {
    const { service, state } = world({ servers: [], profiles: PROFILES() });
    state.items.set('mine', { command: 'npx' });
    state.layerFails.set('work', new SessionMcpRefusal(409, 'mcp_profile_changed', 'The profile moved.'));

    const actual = await refusalOf(
      service.adopt({ id: await idOf(service, 'mine', 'added'), layer: 'personal', profiles: ['work'] }, OWNER),
    );

    expect(actual.message).toBe('“mine” is added, but not to work: The profile moved.');
    expect(state.removedItems).toEqual([]);
  });

  test('a profile change held for the owner says it waits; any other failure is passed on', async () => {
    const { service, state } = world({ servers: [KEYED()], profiles: PROFILES() });
    state.layerFails.set('work', new SessionMcpRefusal(409, 'mcp_change_held', 'The profile change is held.'));

    const held = await service.adopt({ id: await idOf(service, 'acme'), layer: 'personal', profiles: ['work'] }, OWNER);
    state.layerFails.set('default', new Error('broken'));
    const id = await idOf(service, 'acme');

    expect(held.held).toEqual(['The profile change is held.']);
    await expect(service.adopt({ id, layer: 'personal', profiles: ['default'] }, OWNER)).rejects.toThrow('broken');
  });

  test('a server on for every ferret is not also put in a profile', async () => {
    const { service, state } = world({ servers: [], profiles: PROFILES() });
    state.items.set('mine', { command: 'npx', everywhere: true });

    const actual = await refusalOf(
      service.adopt({ id: await idOf(service, 'mine', 'added'), layer: 'personal', profiles: ['work'] }, OWNER),
    );

    expect(actual.code).toBe('mcp_already_global');
  });
});

describe('turning an added server on for every ferret', () => {
  test('writes only that, and a second time writes nothing', async () => {
    const { service, state } = world();
    state.items.set('mine', { command: 'npx' });

    const first = await service.adopt({ id: await idOf(service, 'mine', 'added'), layer: 'global' }, OWNER);
    const again = await service.adopt({ id: await idOf(service, 'mine', 'added'), layer: 'global' }, OWNER);

    expect([first.unchanged, again.unchanged]).toEqual([false, true]);
    expect(state.writes).toEqual([{ name: 'mine', patch: { everywhere: true }, create: false }]);
  });

  test('says when that waits for the owner, or was not written', async () => {
    const { service, state } = world();
    state.items.set('mine', { command: 'npx' });
    state.outcomes = [
      { kind: 'held', etag: 'h', sentences: ['It waits.'] } as never,
      { kind: 'conflict', etag: 'x' } as never,
    ];
    const id = await idOf(service, 'mine', 'added');

    const held = await service.adopt({ id, layer: 'global' }, OWNER);
    const conflict = await refusalOf(service.adopt({ id, layer: 'global' }, OWNER));

    expect(held.held).toEqual(['It waits.']);
    expect(conflict.code).toBe('mcp_adopt_changed');
  });
});
