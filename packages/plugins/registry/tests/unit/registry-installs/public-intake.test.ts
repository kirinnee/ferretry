import { expect, test } from 'bun:test';
import type { PublicWebLimits, PublicWebResponse } from '@ferretry/kernel/contract';
import type { RegistryFindRead, RegistryFindSource } from '../../../contract/find.ts';
import { RegistryPublicIntake } from '../../../daemon/lib/registry-installs/public-intake.ts';
import { crypto, newIdentity, publish, skillItem } from '../../support/registry-fixtures.ts';
import { GOVERNANCE, STEP_UP, projectTarget, rig } from './service-support.ts';
import { GitHubIntakeError } from '../../../daemon/lib/share/github-shapes.ts';
import { publicAddress, reviewLocator } from '../../../app/features/registries/public-install-model.ts';

const key = 'io.example/weather';
const version = '1.2.3';
const full = 'a'.repeat(40);
const locator = { type: 'list' as const, list: 'mcp-registry', key, version };
const setup: RegistryFindRead = {
  kind: 'setup',
  name: key,
  version,
  itemName: 'weather',
  setup: { transport: 'command', command: 'npx', args: ['-y', 'weather@1.2.3'], env: {} },
  source: { url: 'https://registry.example/entry', namespace: key, revision: version },
  review: [],
};
function world(
  options: {
    read?: RegistryFindRead;
    absent?: boolean;
    active?: () => boolean;
    status?: number;
    body?: string;
    mime?: string;
    fail?: boolean;
    noReader?: boolean;
    parseThrows?: boolean;
    finalUrl?: string;
    githubCommit?: () => string;
    githubFail?: Error;
    bodyBytes?: Uint8Array;
  } = {},
) {
  const calls: { url: string; limits: PublicWebLimits }[] = [];
  const githubReads: unknown[] = [];
  const source: RegistryFindSource = {
    name: 'Example list',
    type: 'public',
    page: async () => ({ entries: [] }),
    ...(options.active === undefined ? {} : { active: options.active }),
    ...(options.noReader
      ? {}
      : {
          read: {
            address: () => 'https://registry.example/entry',
            parse: () => {
              if (options.parseThrows) throw new Error('unreadable input');
              return options.read ?? setup;
            },
          },
        }),
  };
  const intake = new RegistryPublicIntake({
    crypto,
    web: {
      get: async (url, limits): Promise<PublicWebResponse> => {
        calls.push({ url, limits });
        if (options.fail) throw new Error('unreachable');
        return {
          url: options.finalUrl ?? url,
          status: options.status ?? 200,
          headers: { 'content-type': options.mime ?? 'text/plain' },
          body: options.bodyBytes ?? new TextEncoder().encode(options.body ?? '# Instructions\nRead everything.'),
        };
      },
    },
    list: () => (options.absent ? undefined : { source, hosts: ['registry.example'] }),
    github: {
      resolve: async () => {
        if (options.githubFail !== undefined) throw options.githubFail;
        return {
          repository: 'example/project',
          commit: options.githubCommit?.() ?? full,
          committedAt: '2026-12-01T00:00:00Z',
          ref: 'main',
          repositoryHistory: 'confirmed',
          signedByPerson: false,
        };
      },
      read: async request => {
        githubReads.push(request);
        return {
          repositoryHistory: 'confirmed',
          kind: 'skill',
          source: {
            type: 'public',
            url: options.finalUrl ?? `https://github.com/example/project/tree/${request.commit}/example`,
            namespace: 'example/project',
            revision: request.commit,
            signedByPerson: false,
          },
          files: [
            {
              path: 'SKILL.md',
              content: options.githubCommit === undefined ? '# Whole skill' : `# Whole skill ${request.commit}`,
            },
          ],
          review: [{ label: 'Skill file run.sh (executable in source)', text: 'echo example', document: true }],
          warnings: [],
        };
      },
    },
  });
  return { intake, calls, githubReads };
}

test('a list that says when a version was published has it carried as one instant; a bad date is dropped', async () => {
  if (setup.kind !== 'setup') throw Error('expected setup fixture');
  const dated = await world({ read: { ...setup, publishedAt: '2026-12-19T09:34:45.961138Z' } }).intake.read(locator);
  expect(dated).toMatchObject({ kind: 'public', publishedAt: '2026-12-19T09:34:45.961Z' });
  const bad = await world({ read: { ...setup, publishedAt: 'sometime' } }).intake.read(locator);
  expect(bad).not.toHaveProperty('publishedAt');
  expect(await world().intake.read(locator)).not.toHaveProperty('publishedAt');
});

test('opening a public address returns selection facts only and never echoes a query', async () => {
  const url = 'https://example.org/example/SKILL.md';
  const result = await world().intake.open({ type: 'https', url: `${url}?download=private-marker` });
  expect(result).toMatchObject({
    source: 'public',
    fetchedFrom: url,
    queryOmitted: true,
    locator: { type: 'https', url },
  });
  expect(result.items).toEqual([{ kind: 'skill', name: 'example', summary: 'Skill from example.org' }]);
  expect(JSON.stringify(result)).not.toContain('private-marker');
  expect(result).not.toHaveProperty('provenance');
  expect(result).not.toHaveProperty('files');
});

test('opening a GitHub name returns its full resolved commit for the later review', async () => {
  const result = await world().intake.open({
    type: 'github',
    owner: 'example',
    repo: 'project',
    ref: 'main',
    path: 'example',
  });
  expect(result.locator).toMatchObject({ ref: full });
});

test('malformed source facts, non-UTF-8 bytes and invalid installed names are refused without writes', async () => {
  if (setup.kind !== 'setup') throw Error('expected setup fixture');
  await expect(
    world({ read: { ...setup, source: { ...setup.source, namespace: '' } } }).intake.read(locator),
  ).rejects.toThrow('This public item does not carry a valid source and full pin.');
  await expect(
    world({ bodyBytes: new Uint8Array([0xc3, 0x28]) }).intake.read({
      type: 'https',
      url: 'https://example.org/example/SKILL.md',
    }),
  ).rejects.toThrow('This address did not return a text item.');
  for (const type of ['https', 'github'] as const) {
    const request =
      type === 'https'
        ? { type, url: 'https://example.org/example/SKILL.md', name: 'bad name' }
        : { type, owner: 'example', repo: 'project', ref: full, path: 'example', name: 'bad name' };
    await expect(world().intake.read(request)).rejects.toThrow(
      'Choose a short name using letters, digits, dashes or underscores for this skill.',
    );
  }
  await expect(
    world().intake.read({ type: 'github', owner: 'example', repo: 'project', ref: 'HEAD', path: 'example' }),
  ).rejects.toThrow('Choose a GitHub repository, skill folder and named ref or full commit.');
  await expect(
    world({ githubFail: new Error('internal details') }).intake.read({
      type: 'github',
      owner: 'example',
      repo: 'project',
      ref: 'main',
      path: 'example',
    }),
  ).rejects.toThrow('This GitHub folder could not be read completely at its full commit; nothing changed.');
});

test('a valid signed export carrying no item still grants no install', async () => {
  const identity = await newIdentity();
  const signed = await publish(identity, []);
  const file = { format: 'ferretry-catalog-file', version: 1, exportedAt: '2026-12-01T00:00:00Z', ...signed };
  await expect(
    world({ body: JSON.stringify(file), mime: 'application/json' }).intake.read({
      type: 'https',
      url: 'https://example.org/export.json',
    }),
  ).rejects.toThrow('Choose one item from this signed export before reviewing an install.');
});

test('a pasted branch moving after open and again after preview installs only the first commit bytes', async () => {
  let branch = full;
  const w = world({ githubCommit: () => branch });
  const address = publicAddress('https://github.com/example/project/tree/main/example');
  if (!address.ok) throw new Error(address.sentence);
  const opened = await w.intake.open(address.locator);
  const locator = reviewLocator(address.locator, opened, 0);
  expect(locator).toMatchObject({ ref: full });
  branch = 'b'.repeat(40);
  const r = rig({ publicReader: w.intake });
  const preview = await r.service.previewPublic('project', { public: locator, target: projectTarget() });
  expect(preview.provenance).toMatchObject({ revision: full });
  branch = 'c'.repeat(40);
  const installed = await r.service.apply('project', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE);
  expect(installed.install.provenance).toMatchObject({ revision: full });
  expect([...r.folders.folders.values()].map(files => [...files])).toEqual([[['SKILL.md', `# Whole skill ${full}`]]]);
  expect(w.githubReads).toEqual([
    { repository: 'example/project', commit: full, path: 'example', kind: 'skill' },
    { repository: 'example/project', commit: full, path: 'example', kind: 'skill' },
  ]);
});

test.each(['github_ref_unknown', 'github_not_found', 'github_folder_empty'])(
  'a missing GitHub name explains slash-branch ambiguity: %s',
  async code => {
    const w = world({ githubFail: new GitHubIntakeError(code, 'Internal details') });
    await expect(
      w.intake.open({ type: 'github', owner: 'example', repo: 'project', ref: 'feature', path: 'name/example' }),
    ).rejects.toThrow(
      'This branch or folder was not found. For a branch with a slash in its name, paste the address at a commit.',
    );
  },
);

test('a signed multi-item export must verify every item before returning selection facts', async () => {
  const identity = await newIdentity();
  const first = skillItem(identity.daemonId);
  const second = { ...first, itemId: `itm_${'b'.repeat(22)}`, name: 'second' };
  const signed = await publish(identity, [first, second]);
  const file = { format: 'ferretry-catalog-file', version: 1, exportedAt: '2026-12-01T00:00:00Z', ...signed };
  const url = 'https://example.org/export.json';
  const w = world({ body: JSON.stringify(file), mime: 'application/json' });
  const result = await w.intake.open({ type: 'https', url: `${url}?download=private-marker` });
  expect(result.source).toBe('registry');
  expect(result.items.map(item => item.name)).toEqual([first.name, second.name]);
  expect(result.fetchedFrom).toBe(url);
  expect(JSON.stringify(result)).not.toContain('private-marker');
  const chosen = await w.intake.read({ type: 'https', url, itemId: second.itemId });
  if (chosen.kind !== 'registry') throw new Error('expected verified selection');
  expect(chosen.signed.item).toEqual(second);
  const broken = { ...file, items: [first, { ...second, summary: 'Changed' }] };
  await expect(
    world({ body: JSON.stringify(broken), mime: 'application/json' }).intake.open({ type: 'https', url }),
  ).rejects.toThrow();
});

test.each(['list', 'github', 'https'] as const)(
  'the %s door returns no source query, and explains its omission',
  async type => {
    const url =
      type === 'github'
        ? `https://github.com/example/project/tree/${full}/example`
        : type === 'list'
          ? 'https://registry.example/entry'
          : 'https://example.org/example/SKILL.md';
    const w = world({ finalUrl: `${url}?download=private-marker` });
    const result = await w.intake.read(
      type === 'list'
        ? locator
        : type === 'github'
          ? { type, owner: 'example', repo: 'project', ref: full, path: 'example' }
          : { type, url: `${url}?download=private-marker` },
    );
    if (result.kind !== 'public') throw new Error('expected public');
    expect(result.provenance.url).toBe(url);
    expect(result.review?.some(entry => entry.text === 'Address shown without its query.')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private-marker');
  },
);

test('a query used only to fetch remains hashed into source identity, even when a redirect omits it', async () => {
  const url = 'https://example.org/example/SKILL.md';
  const first = await world({ finalUrl: url }).intake.read({ type: 'https', url: `${url}?download=first-marker` });
  const second = await world({ finalUrl: url }).intake.read({ type: 'https', url: `${url}?download=second-marker` });
  if (first.kind !== 'public' || second.kind !== 'public') throw new Error('expected public');
  expect(first.provenance.url).toBe(url);
  expect(second.provenance.url).toBe(url);
  expect(first.provenance.sourceKey).not.toBe(second.provenance.sourceKey);
  expect(first.review?.some(entry => entry.text === 'Address shown without its query.')).toBe(true);
  expect(JSON.stringify([first, second])).not.toContain('-marker');
});

test('a signed export drops its fetched query without changing any signed facts', async () => {
  const identity = await newIdentity();
  const signed = await publish(identity, [skillItem(identity.daemonId)]);
  const file = { format: 'ferretry-catalog-file', version: 1, exportedAt: '2026-12-01T00:00:00Z', ...signed };
  const url = 'https://example.org/export.json';
  const result = await world({ body: JSON.stringify(file), mime: 'application/json' }).intake.read({
    type: 'https',
    url: `${url}?download=private-marker`,
  });
  if (result.kind !== 'registry') throw new Error('expected registry');
  expect(result.fetchedFrom).toBe(url);
  expect(result).toHaveProperty('queryOmitted', true);
  const item = signed.items[0];
  if (item === undefined) throw new Error('expected one signed item');
  expect(result.signed).toEqual({ signedManifest: signed.signedManifest, item });
  expect(JSON.stringify(result)).not.toContain('private-marker');
});

test('Registry fetches one exact setup with the owner host limit, then records a public origin', async () => {
  const w = world();
  const read = await w.intake.read(locator);
  expect(w.calls).toHaveLength(1);
  expect(w.calls[0]?.limits).toEqual({
    maxBytes: 2 * 1024 * 1024,
    maxHeaderBytes: 16_384,
    timeoutMs: 20_000,
    allowedHosts: ['registry.example'],
    accept: 'application/json',
  });
  expect(read.kind).toBe('public');
  if (read.kind !== 'public') throw new Error('expected public setup');
  expect(read.provenance).toMatchObject({
    source: 'public',
    signedByPerson: false,
    revision: version,
    find: { list: locator.list, key, name: 'Example list' },
  });
  expect(read.provenance.digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
  expect(read.item).not.toHaveProperty('publisher');
});

test.each([
  { absent: true },
  { active: () => false },
  { noReader: true },
  { status: 404 },
  { status: 410 },
  { status: 503 },
  { fail: true },
  { read: { ...setup, name: 'io.other/weather' } },
  { read: { ...setup, version: '2.0.0' } },
  { read: { ...setup, source: { ...setup.source, revision: '2.0.0' } } },
  { read: { kind: 'gone' as const, sentence: 'This version is gone.' } },
  { read: { kind: 'cannot-express' as const, sentence: 'This entry cannot be expressed exactly.' } },
])('unavailable, changed or unexpressible entries refuse before preview: %#', async options => {
  await expect(world(options).intake.read(locator)).rejects.toThrow();
});

test('taking a list away during the read refuses the setup', async () => {
  let asked = 0;
  const w = world({ active: () => ++asked === 1 });
  await expect(w.intake.read(locator)).rejects.toThrow('switched off');
});

test('a throwing active check is off and makes no network call', async () => {
  const w = world({
    active: () => {
      throw new Error('state unavailable');
    },
  });
  await expect(w.intake.read(locator)).rejects.toThrow('This list is off');
  expect(w.calls).toEqual([]);
});

test('an unreadable parser response is one refusal without implementation details', async () => {
  await expect(world({ parseThrows: true }).intake.read(locator)).rejects.toThrow('cannot be read as one exact setup');
});

test('a named GitHub ref is resolved, only a full commit is read, and executable labels survive', async () => {
  const w = world();
  const result = await w.intake.read({
    type: 'github',
    owner: 'example',
    repo: 'project',
    ref: 'main',
    path: 'example',
  });
  expect(w.githubReads).toEqual([{ repository: 'example/project', commit: full, path: 'example', kind: 'skill' }]);
  if (result.kind !== 'public') throw new Error('expected public');
  expect(result.provenance.revision).toBe(full);
  expect(result.review?.[0]?.label).toContain('executable in source');
  expect(result.provenance).not.toHaveProperty('ref');
});

test('one SKILL.md keeps all bytes and a full content pin; a changed file is a new pin', async () => {
  const url = 'https://example.org/skills/example/SKILL.md';
  const first = await world({ body: '# First' }).intake.read({ type: 'https', url });
  const second = await world({ body: '# Second' }).intake.read({ type: 'https', url });
  if (first.kind !== 'public' || second.kind !== 'public') throw new Error('expected public');
  expect(first.provenance.sourceKey).toBe(second.provenance.sourceKey);
  expect(first.provenance.revision).toMatch(/^sha256:[0-9a-f]{64}$/u);
  expect(first.provenance.revision).not.toBe(second.provenance.revision);
  expect(first.item.kind === 'skill' && first.item.skill.files[0]?.content).toBe('# First');
});

test.each(['https', 'github'] as const)(
  'different names for the same %s skill have separate install identities',
  async type => {
    const w = world();
    const base =
      type === 'https'
        ? { type, url: 'https://example.org/example/SKILL.md' }
        : { type, owner: 'example', repo: 'project', ref: full, path: 'example' };
    const first = await w.intake.read({ ...base, name: 'first-copy' });
    const second = await w.intake.read({ ...base, name: 'second-copy' });
    if (first.kind !== 'public' || second.kind !== 'public') throw new Error('expected two public skills');
    expect(first.provenance.sourceKey).not.toBe(second.provenance.sourceKey);
    expect(first.item.name).toBe('first-copy');
    expect(second.item.name).toBe('second-copy');
  },
);

test('two named copies install independently and removing one preserves the other copy and its record', async () => {
  const r = rig({ publicReader: world().intake });
  const target = projectTarget();
  const installs = [];
  for (const name of ['first-copy', 'second-copy']) {
    const preview = await r.service.previewPublic('project', {
      public: { type: 'https', url: 'https://example.org/example/SKILL.md', name },
      target,
    });
    installs.push(await r.service.apply('project', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE));
  }
  expect(r.store.state.installs.map(record => record.provenance.name).sort()).toEqual(['first-copy', 'second-copy']);
  expect(r.folders.folders.size).toBe(2);
  const first = [...r.folders.folders].find(([path]) => path.endsWith('/first-copy'));
  const second = installs[1];
  if (first === undefined || second === undefined) throw new Error('expected independent installed copies');
  await r.service.remove('project', second.install.installId, GOVERNANCE, STEP_UP);
  expect(r.store.state.installs.map(record => record.provenance.name)).toEqual(['first-copy']);
  expect([...r.folders.folders]).toEqual([first]);
});

test.each([
  { body: '<!doctype html><html>Page</html>', mime: 'text/html' },
  { body: 'ordinary page', url: 'https://example.org/page' },
  { body: '{broken', mime: 'application/json' },
  { body: '{}', mime: 'application/json' },
  { status: 500 },
  { fail: true },
])('an arbitrary page, damaged signed file or failed read is refused: %#', async options => {
  await expect(
    world(options).intake.read({ type: 'https', url: options.url ?? 'https://example.org/example/SKILL.md' }),
  ).rejects.toThrow();
});

test('a complete signed export retains its signature origin and only the review gets Fetched from', async () => {
  const identity = await newIdentity();
  const signed = await publish(identity, [skillItem(identity.daemonId)]);
  const file = { format: 'ferretry-catalog-file', version: 1, exportedAt: '2026-12-01T00:00:00Z', ...signed };
  const url = 'https://example.org/export.json';
  const result = await world({ body: JSON.stringify(file), mime: 'application/json' }).intake.read({
    type: 'https',
    url,
  });
  expect(result.kind).toBe('registry');
  if (result.kind !== 'registry') throw new Error('expected registry');
  const first = signed.items[0];
  if (first === undefined) throw new Error('expected one item');
  expect(result.signed).toEqual({ signedManifest: signed.signedManifest, item: first });
  expect(result.fetchedFrom).toBe(url);
  const broken = { ...file, items: signed.items.map(item => ({ ...item, summary: 'Tampered' })) };
  await expect(
    world({ body: JSON.stringify(broken), mime: 'application/json' }).intake.read({ type: 'https', url }),
  ).rejects.toThrow();
});
