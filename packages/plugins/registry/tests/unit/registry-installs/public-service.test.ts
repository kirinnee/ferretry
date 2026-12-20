import { expect, test } from 'bun:test';
import type { RegistryPublicProvenance, RegistryReviewItem } from '../../../contract/wire/index.ts';
import { GOVERNANCE, STEP_UP, projectTarget, runtimeTarget, request, rig } from './service-support.ts';
import { crypto, newIdentity, mcpItem, publish, skillItem } from '../../support/registry-fixtures.ts';
import { canonicalJson } from '@ferretry/std';
import { RegistryInstallSchema } from '../../../contract/wire/registry-install.ts';

const origin = (revision = '1.2.3'): RegistryPublicProvenance => ({
  source: 'public',
  url: 'https://registry.example/weather',
  namespace: 'io.example/weather',
  revision,
  signedByPerson: false,
  sourceKey: 'list:example/weather',
  kind: 'mcp',
  name: 'weather',
  digest: `sha256:${'a'.repeat(64)}`,
});
const item: RegistryReviewItem = {
  kind: 'mcp',
  name: 'weather',
  summary: 'Weather',
  mcp: {
    transport: 'command',
    command: 'npx',
    args: ['-y', 'weather@1.2.3'],
    env: { WEATHER_KEY: `\${secret:WEATHER_KEY}` },
  },
};
const publicLocator = { type: 'list' as const, list: 'example', key: 'weather', version: '1.2.3' };
const machine = { scope: 'machine' as const };

test('an enabled public MCP update identifies who receives it, and refuses a changed or unreadable use state', async () => {
  const r = rig({ publicReader: { read: async () => ({ kind: 'public', item, provenance: origin() }) } });
  const first = await r.service.previewPublic('machine', { public: publicLocator, target: machine });
  await r.service.apply('machine', { previewId: first.previewId, secretBindings: { WEATHER_KEY: null } }, GOVERNANCE);
  const use = { everywhere: false, profiles: ['work'] };
  Object.assign(r.fleet.api, { mcpUse: async () => use });
  const preview = await r.service.previewPublic('machine', { public: publicLocator, target: machine });
  expect(preview).toHaveProperty('mcpUse', use);
  use.profiles = ['play'];
  await expect(
    r.service.apply('machine', { previewId: preview.previewId, secretBindings: { WEATHER_KEY: null } }, GOVERNANCE),
  ).rejects.toThrow('Who has this server on changed');
  expect(r.store.writes).toBe(1);
  const reviewed = await r.service.previewPublic('machine', { public: publicLocator, target: machine });
  const result = await r.service.apply(
    'machine',
    { previewId: reviewed.previewId, secretBindings: { WEATHER_KEY: null } },
    GOVERNANCE,
  );
  expect(result.notes.join(' ')).toContain('This server is on for play. New ferrets use this version.');
  expect(result.notes.join(' ')).not.toContain('switched off');
  use.everywhere = true;
  const global = await r.service.previewPublic('machine', { public: publicLocator, target: machine });
  const globalResult = await r.service.apply(
    'machine',
    { previewId: global.previewId, secretBindings: { WEATHER_KEY: null } },
    GOVERNANCE,
  );
  expect(globalResult.notes.join(' ')).toContain('This server is on for every ferret. New ferrets use this version.');
  const beforeLost = await r.service.previewPublic('machine', { public: publicLocator, target: machine });
  Object.assign(r.fleet.api, { mcpUse: undefined });
  await expect(
    r.service.apply('machine', { previewId: beforeLost.previewId, secretBindings: { WEATHER_KEY: null } }, GOVERNANCE),
  ).rejects.toThrow('cannot tell who has this server on');
  await expect(r.service.previewPublic('machine', { public: publicLocator, target: machine })).rejects.toThrow(
    'cannot tell who has this server on',
  );
});

test('an unavailable public reader or a mismatched route scope refuses before a preview or write', async () => {
  const absent = rig();
  await expect(absent.service.previewPublic('machine', { public: publicLocator, target: machine })).rejects.toThrow(
    'Public downloads are unavailable',
  );
  const r = rig({ publicReader: { read: async () => ({ kind: 'public', item, provenance: origin() }) } });
  await expect(r.service.previewPublic('project', { public: publicLocator, target: machine })).rejects.toThrow(
    'The review and its target must have the same scope.',
  );
  expect(r.previews.size).toBe(0);
  expect(r.store.writes).toBe(0);
});

test.each(['name', 'kind'] as const)('an earlier public identity cannot silently change its %s', async change => {
  const r = rig({ publicReader: { read: async () => ({ kind: 'public', item, provenance: origin() }) } });
  const preview = await r.service.previewPublic('machine', { public: publicLocator, target: machine });
  await r.service.apply('machine', { previewId: preview.previewId, secretBindings: { WEATHER_KEY: null } }, GOVERNANCE);
  const record = r.store.state.installs[0];
  if (record === undefined) throw Error('missing install');
  r.store.state = {
    ...r.store.state,
    installs: [
      {
        ...record,
        provenance: { ...origin(), ...(change === 'name' ? { name: 'earlier-name' } : { kind: 'skill' as const }) },
      },
    ],
  };
  const writes = r.store.writes;
  await expect(r.service.previewPublic('machine', { public: publicLocator, target: machine })).rejects.toThrow(
    'An installed public item cannot change its kind or installed name',
  );
  expect(r.store.writes).toBe(writes);
});

test('opening selection facts delegates to the guarded reader without creating a preview or writing', async () => {
  const answer = {
    locator: publicLocator,
    source: 'public' as const,
    fetchedFrom: origin().url,
    items: [{ kind: 'mcp' as const, name: item.name, summary: item.summary }],
  };
  const calls: unknown[] = [];
  const r = rig({
    publicReader: {
      read: async () => {
        throw new Error('not a preview');
      },
      open: async locator => {
        calls.push(locator);
        return answer;
      },
    },
  });
  expect(await r.inner.openPublic(publicLocator)).toEqual(answer);
  expect(calls).toEqual([publicLocator]);
  expect(r.previews.size).toBe(0);
  expect(r.store.writes).toBe(0);
});

test.each([
  undefined,
  {
    read: async () => {
      throw new Error('not used');
    },
  },
])('opening refuses an unavailable metadata reader: %#', async publicReader => {
  const r = rig({ publicReader });
  await expect(r.inner.openPublic(publicLocator)).rejects.toThrow('Public downloads are unavailable on this machine.');
  expect(r.store.writes).toBe(0);
});

test('a multi-item selection cannot become a held install until the person chooses one item', async () => {
  const identity = await newIdentity();
  const signed = await publish(identity, [skillItem(identity.daemonId)]);
  const file = {
    format: 'ferretry-catalog-file' as const,
    version: 1 as const,
    exportedAt: '2026-12-01T00:00:00Z',
    ...signed,
    items: [...signed.items],
  };
  const r = rig({
    publicReader: { read: async () => ({ kind: 'selection', file, fetchedFrom: 'https://example.org/export.json' }) },
  });
  await expect(r.service.previewPublic('machine', { public: publicLocator, target: machine })).rejects.toThrow(
    'Choose one item from this signed export',
  );
  expect(r.previews.size).toBe(0);
  expect(r.store.writes).toBe(0);
});

test.each(['public', 'registry'] as const)('a destination conflict identifies its %s holder in words', async source => {
  const name = source === 'registry' ? 'acme-mcp' : item.name;
  let other = false;
  const nextItem = { ...item, name };
  const r = rig({
    publicReader: {
      read: async () => ({
        kind: 'public',
        item: nextItem,
        provenance: {
          ...origin(),
          name,
          ...(other ? { sourceKey: 'another-source', url: 'https://other.example/setup' } : {}),
        },
      }),
    },
  });
  let expected: string[];
  if (source === 'registry') {
    const identity = await newIdentity();
    const first = await r.service.preview('machine', await request(identity, mcpItem(identity.daemonId), machine));
    await r.service.apply('machine', { previewId: first.previewId, secretBindings: { ACME_TOKEN: null } }, GOVERNANCE);
    expected = [first.provenance.publisherName, first.provenance.registryName];
  } else {
    const first = await r.service.previewPublic('machine', { public: publicLocator, target: machine });
    await r.service.apply('machine', { previewId: first.previewId, secretBindings: { WEATHER_KEY: null } }, GOVERNANCE);
    expected = ['registry.example'];
  }
  const state = structuredClone(r.store.state);
  other = true;
  try {
    await r.service.previewPublic('machine', { public: publicLocator, target: machine });
    throw new Error('expected conflict');
  } catch (error) {
    const sentence = error instanceof Error ? error.message : '';
    for (const words of expected) expect(sentence).toContain(words);
    expect(sentence).not.toContain('https://registry.example/weather');
  }
  expect(r.store.state).toEqual(state);
});

test('public source queries never reach a preview, installed metadata, or a list response', async () => {
  const raw = { ...origin(), url: `${origin().url}?download=private-marker` };
  const r = rig({ publicReader: { read: async () => ({ kind: 'public', item, provenance: raw }) } });
  const preview = await r.service.previewPublic('machine', { public: publicLocator, target: machine });
  expect(preview.provenance).toMatchObject({ url: origin().url });
  expect(preview.review.some(entry => entry.text === 'Address shown without its query.')).toBe(true);
  const installed = await r.service.apply(
    'machine',
    { previewId: preview.previewId, secretBindings: { WEATHER_KEY: null } },
    GOVERNANCE,
  );
  expect(JSON.stringify([preview, installed, r.store.state])).not.toContain('private-marker');
  const record = r.store.state.installs[0];
  if (record === undefined) throw new Error('expected install');
  record.provenance = raw;
  const listed = await r.service.list();
  expect(JSON.stringify(listed)).not.toContain('private-marker');
  const removed = await r.service.remove('machine', installed.install.installId, GOVERNANCE, STEP_UP);
  expect(JSON.stringify(removed)).not.toContain('private-marker');
});

test.each([false, true])(
  'a signed fetched address is shown without its query, preserving registry provenance: %s',
  async alreadyOmitted => {
    const identity = await newIdentity();
    const signed = await request(identity, mcpItem(identity.daemonId), machine);
    const url = 'https://example.org/export.json';
    const r = rig({
      publicReader: {
        read: async () => ({
          kind: 'registry',
          signed,
          fetchedFrom: alreadyOmitted ? url : `${url}?download=private-marker`,
          ...(alreadyOmitted ? { queryOmitted: true } : {}),
        }),
      },
    });
    const preview = await r.service.previewPublic('machine', { public: publicLocator, target: machine });
    expect(preview.provenance.source).toBe('registry');
    expect(preview.review).toContainEqual({ label: 'Fetched from', text: url, document: false });
    expect(preview.review.some(entry => entry.text === 'Address shown without its query.')).toBe(true);
    expect(JSON.stringify(preview)).not.toContain('private-marker');
  },
);

test('a stored signed MCP setup can be reviewed and updated from a new signed file without choosing a profile', async () => {
  const identity = await newIdentity();
  const r = rig();
  const first = await r.service.preview('machine', await request(identity, mcpItem(identity.daemonId), machine));
  await r.service.apply('machine', { previewId: first.previewId, secretBindings: { ACME_TOKEN: null } }, GOVERNANCE);
  const next = await r.service.preview(
    'machine',
    await request(identity, mcpItem(identity.daemonId, { itemVersion: 2 }), machine, { revision: 2 }),
  );
  expect(next.replaces?.version).toBe(1);
  expect(next.destination).toBe('the MCP setup acme-mcp on this machine');
  expect(next.target).toEqual(machine);
  const updated = await r.service.apply(
    'machine',
    { previewId: next.previewId, secretBindings: { ACME_TOKEN: null } },
    GOVERNANCE,
  );
  expect(updated.notes).toContain('Updated. Your runtime choices for this server are unchanged.');
});

test('a public machine setup cannot silently drop a manually registered OAuth client', async () => {
  const remote: RegistryReviewItem = {
    ...item,
    mcp: { transport: 'url', url: 'https://example.org/mcp', auth: 'oauth', oauth: { clientId: 'example-client' } },
  };
  const r = rig({ publicReader: { read: async () => ({ kind: 'public', item: remote, provenance: origin() }) } });
  await expect(r.service.previewPublic('machine', { public: publicLocator, target: machine })).rejects.toThrow(
    'OAuth client registered by hand',
  );
  expect(r.fleet.proposed).toEqual([]);
});

test('public MCP uses the ordinary held preview and install transaction, with no publisher or runtime target', async () => {
  let reads = 0;
  let offline = false;
  const r = rig({
    publicReader: {
      read: async () => {
        reads += 1;
        if (offline) throw new Error('offline');
        return { kind: 'public', item, provenance: origin() };
      },
    },
  });
  const preview = await r.service.previewPublic('machine', { public: publicLocator, target: machine });
  expect(preview.target).toEqual(machine);
  expect(preview.publisher).toBeUndefined();
  expect(preview.secrets).toEqual([{ placeholder: 'WEATHER_KEY', held: false }]);
  expect(preview.provenance).not.toHaveProperty('publisher');
  expect(r.store.writes).toBe(0);
  offline = true;
  const installed = await r.service.apply(
    'machine',
    { previewId: preview.previewId, secretBindings: { WEATHER_KEY: null } },
    GOVERNANCE,
  );
  expect(reads).toBe(1);
  expect(RegistryInstallSchema.parse(installed.install)).toEqual(installed.install);
  expect(installed.notes).toContain('Installed, switched off. Turn it on for a runtime in Settings › MCP.');
  expect(r.fleet.proposed[0]).toMatchObject({ kind: 'registry.install', storeOnly: true });
  expect(r.fleet.proposed[0]).not.toHaveProperty('profile');
  expect(r.store.state.publishers).toEqual({});
  expect(r.store.state.pins).toEqual({});
  expect(r.store.state.revisions).toEqual({});
  await expect(
    r.service.apply('machine', { previewId: preview.previewId, secretBindings: { WEATHER_KEY: null } }, GOVERNANCE),
  ).rejects.toThrow('already used');
  await r.service.remove('machine', installed.install.installId, GOVERNANCE, STEP_UP);
  expect(reads).toBe(1);
  expect(r.store.state.installs).toEqual([]);
});

test('a public update needs a new live review and keeps the same source identity', async () => {
  let version = '1.2.3';
  const r = rig({
    publicReader: {
      read: async () => ({
        kind: 'public',
        item: { ...item, mcp: { ...item.mcp, args: ['-y', `weather@${version}`] } },
        provenance: origin(version),
      }),
    },
  });
  const first = await r.service.previewPublic('machine', { public: publicLocator, target: machine });
  const installed = await r.service.apply(
    'machine',
    { previewId: first.previewId, secretBindings: { WEATHER_KEY: null } },
    GOVERNANCE,
  );
  version = '2.0.0';
  const second = await r.service.previewPublic('machine', { public: { ...publicLocator, version }, target: machine });
  expect(second.replaces).toEqual({ installId: installed.install.installId, version: '1.2.3' });
  expect(second.changes?.entries.some(entry => entry.change === 'changed')).toBe(true);
  const updated = await r.service.apply(
    'machine',
    { previewId: second.previewId, secretBindings: { WEATHER_KEY: null } },
    GOVERNANCE,
  );
  expect(updated.notes).toContain('Installed, switched off. Turn it on for a runtime in Settings › MCP.');
  expect(r.store.state.installs).toHaveLength(1);
});

test('a public MCP review refuses a profile or project target instead of silently turning it on', async () => {
  const r = rig({ publicReader: { read: async () => ({ kind: 'public', item, provenance: origin() }) } });
  for (const target of [projectTarget(), { scope: 'runtime' as const, runtime: 'claude-work', profile: 'work' }])
    await expect(r.service.previewPublic(target.scope, { public: publicLocator, target })).rejects.toThrow(
      'stored switched off',
    );
  expect(r.fleet.proposed).toEqual([]);
  expect(r.store.writes).toBe(0);
});

test('public skill review carries exact files through the same project writer', async () => {
  const skill: RegistryReviewItem = {
    kind: 'skill',
    name: 'example',
    summary: 'Example',
    skill: { files: [{ path: 'SKILL.md', content: '# Read all of this' }] },
  };
  const r = rig({
    publicReader: {
      read: async () => ({
        kind: 'public',
        item: skill,
        provenance: { ...origin('a'.repeat(40)), kind: 'skill', name: 'example' },
      }),
    },
  });
  const preview = await r.service.previewPublic('project', {
    public: { type: 'https', url: 'https://example.org/example/SKILL.md' },
    target: projectTarget(),
  });
  expect(preview.review[0]?.text).toBe('# Read all of this');
  await r.service.apply('project', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE);
  expect(r.folders.folders.get('/work/app/.claude/skills/example')?.get('SKILL.md')).toBe('# Read all of this');
});

test.each(['untagged', 'old-names'])(
  'a stored registry setup still updates after its origin spelling is read: %s',
  async spelling => {
    const identity = await newIdentity();
    const r = rig();
    const target = runtimeTarget();
    const preview = await r.service.preview('runtime', await request(identity, mcpItem(identity.daemonId), target));
    const installed = await r.service.apply(
      'runtime',
      { previewId: preview.previewId, secretBindings: { ACME_TOKEN: null } },
      GOVERNANCE,
    );
    const stored = (await r.fleet.api.storedComponent('mcp', 'acme-mcp')) as Record<string, unknown>;
    const origin = installed.install.provenance;
    if (origin.source !== 'registry') throw new Error('expected signed registry');
    const { source: _source, ...untagged } = origin;
    const { registryId, registryName, ...same } = untagged;
    const before = canonicalJson({
      ...stored,
      installedFrom: spelling === 'untagged' ? untagged : { ...same, catalogId: registryId, catalogName: registryName },
    });
    if (!before.ok) throw new Error('canonical fixture');
    const hash = Array.from(await crypto.sha256(new TextEncoder().encode(before.text)), byte =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    r.store.state = {
      ...r.store.state,
      installs: r.store.state.installs.map(record => ({ ...record, componentSha256: hash })),
    };
    const next = await r.service.preview(
      'runtime',
      await request(identity, mcpItem(identity.daemonId, { itemVersion: 2 }), target, { revision: 2 }),
    );
    expect(next.replaces?.installId).toBe(installed.install.installId);
    // A real edit is still found even when the record has legacy origin metadata.
    const component = r.fleet.components.get('mcp')?.[0];
    if (component === undefined) throw new Error('component missing');
    if (typeof component.detail !== 'object' || component.detail === null)
      throw new Error('expected stored definition');
    r.fleet.components.set('mcp', [{ ...component, detail: { ...component.detail, command: 'edited' } }]);
    await expect(
      r.service.preview(
        'runtime',
        await request(identity, mcpItem(identity.daemonId, { itemVersion: 2 }), target, { revision: 2 }),
      ),
    ).rejects.toThrow('Edited on this machine');
  },
);
