import { beforeEach, expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import { PublicInstallSheet } from '../../../../app/features/registries/public-install-sheet.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { RegistryInstallPreviewSchema, RegistryInstalledSchema } from '../../../../contract/wire/index.ts';
import { fakeClient } from '../support/registry-client.ts';
import { installPreview, installRecord, INSTALL_ID } from '../support/registry-views.ts';
import { byText, click, settle, typeInto } from '../support/dom-form.ts';
import { deferred } from '../support/shared-screens.ts';
import { choose } from '../support/select-box.ts';

beforeEach(() => {
  document.body.replaceChildren();
});
const connection = daemonConnection({ daemonId: 'alpha' });
const locator = { type: 'list' as const, list: 'mcp-registry', key: 'io.example/weather', version: '2.3.4' };
const initial = { locator, name: 'Weather', kind: 'mcp' };
const origin = {
  source: 'public',
  url: 'https://registry.modelcontextprotocol.io/v0.1/weather',
  namespace: 'io.example/weather',
  revision: '2.3.4',
  signedByPerson: false,
  sourceKey: 'public-weather',
  kind: 'mcp',
  name: 'example',
  digest: `sha256:${'a'.repeat(64)}`,
};
const previewOf = (patch: Record<string, unknown> = {}) => {
  const { publisher: _publisher, ...base } = installPreview();
  return RegistryInstallPreviewSchema.parse({
    ...base,
    provenance: origin,
    target: { scope: 'machine' },
    destination: 'the MCP setup example on this machine',
    review: [
      { label: 'Starts', text: 'npx -y example@2.3.4 --mode=read', document: false },
      { label: 'Network host', text: 'weather.example.org', document: false },
    ],
    secrets: [],
    ...patch,
  });
};
const installedOf = (
  preview = previewOf(),
  notes = ['Installed, switched off. Turn it on for a runtime in Settings › MCP.'],
) =>
  RegistryInstalledSchema.parse({
    install: {
      ...installRecord('mcp', 'example'),
      provenance: preview.provenance,
      target: preview.target,
      destination: preview.destination,
    },
    notes,
  });
const q = (selector: string): HTMLElement | null => document.querySelector(selector);
const text = () => document.body.textContent ?? '';
async function show(handlers: Parameters<typeof fakeClient>[0], start: typeof initial | null = initial) {
  const fake = fakeClient(handlers);
  const projects: string[] = [];
  const view = await mount(
    <PublicInstallSheet
      connection={connection}
      {...(start === null ? {} : { initial: start })}
      host={{
        createClient: fake.factory,
        readProjects: async () => {
          projects.push('read');
          return [];
        },
      }}
      onClose={() => {}}
    />,
  );
  await settle();
  return { ...fake, view, projects };
}

test('an exact Find MCP opening shows its whole command and host, never asks for profiles, then links its stored row', async () => {
  const preview = previewOf();
  const w = await show({
    'POST /v1/registry-installs/machine/public-preview': () => preview,
    'POST /v1/registry-installs/machine': () => installedOf(preview),
  });
  expect(text()).toContain('Public listing. Nobody at Ferretry checked it.');
  expect(text()).toContain('registry.modelcontextprotocol.io');
  expect(text()).toContain('npx -y example@2.3.4 --mode=read');
  expect(text()).toContain('weather.example.org');
  expect(text()).toContain('It is installed switched off. Turn it on for a runtime in Settings › MCP.');
  expect(q('[data-registry-target]')).toBeNull();
  expect(w.projects).toEqual([]);
  expect(w.calls).toEqual([
    {
      method: 'POST',
      path: '/v1/registry-installs/machine/public-preview',
      body: { public: locator, target: { scope: 'machine' } },
    },
  ]);
  await click(q('[data-registry-install]'));
  await settle();
  expect(text()).toContain('Installed, switched off. Turn it on for a runtime in Settings › MCP.');
  expect(q('[data-public-stored-link]')?.getAttribute('href')).toBe('/d/alpha/settings/mcp?stored=example');
  expect(w.calls[1]?.body).toEqual({ previewId: preview.previewId, secretBindings: {} });
  expect(w.calls).toHaveLength(2);
  await w.view.unmount();
});

test('a public item under 3 days old says when it opens, and Download now asks the same confirm and says so', async () => {
  const published = new Date(Date.now() - 86_400_000).toISOString();
  const waitsUntil = new Date(Date.now() + 2 * 86_400_000 + 60_000).toISOString();
  const preview = previewOf({
    publishedAt: published,
    waitsUntil,
    warnings: [{ code: 'brand-new', text: 'Published 1 day ago. New items have had little time.' }],
  });
  const w = await show({
    'POST /v1/registry-installs/machine/public-preview': () => preview,
    'POST /v1/registry-installs/machine': () => installedOf(preview),
  });
  expect(q('[data-registry-age]')?.textContent).toBe('Published 1 day ago');
  expect(q('[data-registry-age]')?.getAttribute('data-registry-age')).toBe('new');
  expect(text()).toContain('Brand new');
  expect(q('[data-registry-install]')?.textContent).toBe('Opens in 2 days');
  expect(q('[data-registry-install]')?.hasAttribute('disabled')).toBe(true);
  expect(q('[data-registry-wait-note]')?.textContent).toContain('Download now skips the wait');
  expect(q('[data-registry-download-now]')?.textContent).toBe('Download now');
  await click(q('[data-registry-install]'));
  expect(w.calls).toHaveLength(1);
  await click(q('[data-registry-download-now]'));
  await settle();
  expect(w.calls[1]?.body).toEqual({ previewId: preview.previewId, secretBindings: {}, installBeforeWait: true });
  expect(text()).toContain('Installed, switched off.');
  await w.view.unmount();
});

test('an old public item shows its age plainly and the ordinary install button', async () => {
  const preview = previewOf({ publishedAt: new Date(Date.now() - 20 * 86_400_000).toISOString() });
  const w = await show({
    'POST /v1/registry-installs/machine/public-preview': () => preview,
    'POST /v1/registry-installs/machine': () => installedOf(preview),
  });
  expect(q('[data-registry-age]')?.textContent).toBe('Published 20 days ago');
  expect(q('[data-registry-age]')?.getAttribute('data-registry-age')).toBe('old');
  expect(q('[data-registry-download-now]')).toBeNull();
  await click(q('[data-registry-install]'));
  await settle();
  expect(w.calls[1]?.body).toEqual({ previewId: preview.previewId, secretBindings: {} });
  await w.view.unmount();
});

test('an update describes preserved activation instead of claiming it will switch the server off', async () => {
  const preview = previewOf({
    replaces: { installId: INSTALL_ID, version: '1.0.0' },
    mcpUse: { everywhere: false, profiles: ['work'] },
  });
  const w = await show({
    'POST /v1/registry-installs/machine/public-preview': () => preview,
    'POST /v1/registry-installs/machine': () =>
      installedOf(preview, ['Updated. Your runtime choices for this server are unchanged.']),
  });
  expect(text()).toContain('This server is on for work. New ferrets use this version.');
  expect(text()).not.toContain('It is installed switched off.');
  await click(q('[data-registry-install]'));
  await settle();
  expect(text()).toContain('Your runtime choices for this server are unchanged.');
  expect(text()).not.toContain('Installed, switched off.');
  await w.view.unmount();
});

test('a failed review says nothing was installed and shows no switched-off claim', async () => {
  const w = await show({
    'POST /v1/registry-installs/machine/public-preview': () => {
      throw new DaemonCallError(
        409,
        'registry_not_installable',
        'This version was removed, so it cannot be installed.',
      );
    },
  });
  expect(text()).toContain('This version was removed');
  expect(text()).not.toContain('It is installed switched off');
  expect(q('[data-registry-install]')).toBeNull();
  await w.view.unmount();
});

test('an old machine that omits a replacement use state cannot offer Confirm as if the server were off', async () => {
  const w = await show({
    'POST /v1/registry-installs/machine/public-preview': () =>
      previewOf({ replaces: { installId: INSTALL_ID, version: '1.0.0' } }),
  });
  expect(text()).toContain('This machine cannot tell who has this server on.');
  expect((q('[data-registry-install]') as HTMLButtonElement).disabled).toBe(true);
  expect(text()).not.toContain('It is installed switched off.');
  await w.view.unmount();
});

test('a secret suggestion is not a binding: each placeholder needs an explicit choice', async () => {
  const preview = previewOf({
    secrets: [{ placeholder: 'WEATHER_KEY', held: true }],
    review: [{ label: 'REGION suggestion · Shown only. Never filled in for you.', text: 'west', document: false }],
  });
  const w = await show({
    'POST /v1/registry-installs/machine/public-preview': () => preview,
    'GET /v1/secrets': () => ({
      v: 1,
      health: 'ready',
      secrets: [{ name: 'WEATHER_KEY', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }],
      references: [],
    }),
    'POST /v1/registry-installs/machine': () => installedOf(preview),
  });
  expect((q('[data-registry-install]') as HTMLButtonElement).disabled).toBe(true);
  expect(text()).toContain('Shown only. Never filled in for you.');
  expect(q('[data-review-line] .font-mono')?.textContent).toBe('west');
  const picker = q('[data-registry-secret-picker]');
  if (picker === null) throw new Error('expected explicit secret choice');
  await choose(picker, 'Leave unbound');
  expect((q('[data-registry-install]') as HTMLButtonElement).disabled).toBe(false);
  await click(q('[data-registry-install]'));
  await settle();
  expect(w.calls.at(-1)?.body).toEqual({ previewId: preview.previewId, secretBindings: { WEATHER_KEY: null } });
  await w.view.unmount();
});

test('a double press applies the held preview once, with no download or probe', async () => {
  const pending = deferred<ReturnType<typeof installedOf>>();
  const w = await show({
    'POST /v1/registry-installs/machine/public-preview': () => previewOf(),
    'POST /v1/registry-installs/machine': () => pending.promise,
  });
  await interact(() => {
    q('[data-registry-install]')?.click();
    q('[data-registry-install]')?.click();
  });
  await settle();
  expect(w.calls.filter(call => call.path === '/v1/registry-installs/machine')).toHaveLength(1);
  await interact(() => pending.resolve(installedOf()));
  await settle();
  expect(w.calls).toHaveLength(2);
  await w.view.unmount();
});

test('reading secret names never says the item is being installed', async () => {
  const names = deferred<unknown>();
  const w = await show({
    'POST /v1/registry-installs/machine/public-preview': () => previewOf({ secrets: [{ placeholder: 'WEATHER_KEY' }] }),
    'GET /v1/secrets': () => names.promise,
  });
  expect(q('[data-registry-install]')?.textContent).toContain('Reading…');
  expect(text()).not.toContain('Installing…');
  await interact(() => names.resolve({ v: 1, health: 'ready', secrets: [], references: [] }));
  await settle();
  expect(q('[data-registry-install]')?.textContent).toContain('Install');
  await w.view.unmount();
});

test('a refused stale install requires reading again before the Install button can be pressed', async () => {
  let reads = 0;
  const w = await show({
    'POST /v1/registry-installs/machine/public-preview': () => {
      reads += 1;
      return previewOf();
    },
    'POST /v1/registry-installs/machine': () => {
      throw new DaemonCallError(409, 'registry_install_conflict', 'This changed since you read it. Open it again.');
    },
  });
  await click(q('[data-registry-install]'));
  await settle();
  expect(text()).toContain('This changed since you read it. Open it again.');
  expect((q('[data-registry-install]') as HTMLButtonElement).disabled).toBe(true);
  await click(byText(document.body, 'button', 'Read the current version again'));
  await settle();
  expect(reads).toBe(2);
  expect((q('[data-registry-install]') as HTMLButtonElement).disabled).toBe(false);
  await w.view.unmount();
});

test('a download query is used privately for the fresh review and never shown as a source', async () => {
  const url = 'https://example.org/example/SKILL.md';
  const w = await show(
    {
      'POST /v1/registry/public/open': () => ({
        locator: { type: 'https', url },
        source: 'public',
        fetchedFrom: url,
        queryOmitted: true,
        items: [{ kind: 'mcp', name: 'example', summary: 'Example' }],
      }),
      'POST /v1/registry-installs/machine/public-preview': () => previewOf(),
    },
    null,
  );
  await typeInto(q('[data-public-address]'), `${url}?download=private-marker`);
  await click(q('[data-public-open]'));
  await settle();
  expect(text()).toContain('Address shown without its query.');
  expect(text()).not.toContain('private-marker');
  expect(w.calls[1]?.body).toEqual({
    public: { type: 'https', url: `${url}?download=private-marker` },
    target: { scope: 'machine' },
  });
  expect(w.projects).toEqual([]);
  await w.view.unmount();
});

test('a source that offers several items lists each with its kind, and says it lists what installs, not what it does', async () => {
  const url = 'https://example.org/export.json';
  const w = await show(
    {
      'POST /v1/registry/public/open': () => ({
        locator: { type: 'https', url },
        source: 'registry',
        fetchedFrom: url,
        items: [
          { kind: 'mcp', name: 'weather', summary: 'Forecasts' },
          { kind: 'skill', name: 'notes', summary: 'Meeting notes' },
        ],
      }),
    },
    null,
  );
  await typeInto(q('[data-public-address]'), url);
  await click(q('[data-public-open]'));
  await settle();
  expect([...document.querySelectorAll('[data-public-item-kind]')].map(node => node.textContent)).toEqual([
    'MCP server',
    'Skill',
  ]);
  expect(q('[data-will-install-line]')?.textContent).toBe('This lists what it installs, not what it does.');
  await w.view.unmount();
});

test('a source that offers ONE item names it with its kind and says the same honest line', async () => {
  const url = 'https://example.org/export.json';
  const w = await show(
    {
      'POST /v1/registry/public/open': () => ({
        locator: { type: 'https', url },
        source: 'registry',
        fetchedFrom: url,
        items: [{ kind: 'skill', name: 'notes', summary: 'Meeting notes' }],
      }),
    },
    null,
  );
  await typeInto(q('[data-public-address]'), url);
  await click(q('[data-public-open]'));
  await settle();
  expect([...document.querySelectorAll('[data-public-item-kind]')].map(node => node.textContent)).toEqual(['Skill']);
  expect(q('[data-will-install-line]')?.textContent).toBe('This lists what it installs, not what it does.');
  await w.view.unmount();
});

test('a signed export retains the unknown signer warning and shows its fetched address without unsigned wording', async () => {
  const preview = installPreview({
    target: { scope: 'machine' },
    secrets: [],
    review: [{ label: 'Fetched from', text: 'https://example.org/export.json', document: false }],
  });
  const w = await show(
    {
      'POST /v1/registry/public/open': () => ({
        locator: { type: 'https', url: 'https://example.org/export.json' },
        source: 'registry',
        fetchedFrom: 'https://example.org/export.json',
        items: [{ kind: 'mcp', name: 'example', summary: 'Example' }],
      }),
      'POST /v1/registry-installs/machine/public-preview': () => preview,
    },
    null,
  );
  await typeInto(q('[data-public-address]'), 'https://example.org/export.json');
  await click(q('[data-public-open]'));
  await settle();
  expect(q('[data-registry-first-seen]')).not.toBeNull();
  expect(text()).toContain('https://example.org/export.json');
  expect(text()).not.toContain('Public listing. Nobody at Ferretry checked it.');
  expect(w.projects).toEqual([]);
  await w.view.unmount();
});

test('public code plugins name the registry path and never ask for a preview', async () => {
  const w = await show(
    {
      'POST /v1/registry/public/open': () => ({
        locator: { type: 'https', url: 'https://example.org/export.json' },
        source: 'registry',
        fetchedFrom: 'https://example.org/export.json',
        items: [{ kind: 'plugin', name: 'example', summary: 'Code plugin' }],
      }),
    },
    null,
  );
  await typeInto(q('[data-public-address]'), 'https://example.org/export.json');
  await click(q('[data-public-open]'));
  await settle();
  expect(text()).toContain('a registry you joined');
  expect(q('[data-registry-install]')).toBeNull();
  expect(w.calls).toHaveLength(1);
  await w.view.unmount();
});

test('a GitHub skill uses the resolved commit and shows every file before the existing project install', async () => {
  const full = 'a'.repeat(40);
  const locator = { type: 'github', owner: 'owner', repo: 'repo', ref: full, path: 'example' };
  const preview = previewOf({
    provenance: {
      ...origin,
      kind: 'skill',
      url: `https://github.com/owner/repo/tree/${full}/example`,
      namespace: 'owner/repo',
      revision: full,
    },
    target: { scope: 'project', projectRoot: '/work/demo', harness: 'claude' },
    review: [
      { label: 'Skill file SKILL.md', text: '# Entire skill', document: true },
      { label: 'Skill file script.sh (executable in source)', text: 'echo all-lines', document: true },
    ],
  });
  const fake = fakeClient({
    'POST /v1/registry/public/open': () => ({
      locator,
      source: 'public',
      fetchedFrom: `https://github.com/owner/repo/tree/${full}/example`,
      items: [{ kind: 'skill', name: 'example', summary: 'Example' }],
    }),
    'POST /v1/registry-installs/project/public-preview': () => preview,
  });
  const view = await mount(
    <PublicInstallSheet
      connection={connection}
      host={{ createClient: fake.factory, projects: [{ name: 'Demo', path: '/work/demo' }], runtimes: [] }}
      onClose={() => {}}
    />,
  );
  await typeInto(q('[data-public-address]'), 'https://github.com/owner/repo/tree/main/example');
  await click(q('[data-public-open]'));
  await settle();
  expect(text()).toContain('main, at commit aaaaaaa');
  expect(fake.calls[0]?.body).toEqual({ public: { ...locator, ref: 'main' } });
  const scope = q('[data-registry-scope]');
  if (scope === null) throw new Error('expected destination picker');
  await choose(scope, 'A project');
  const project = q('[data-registry-project]');
  const harness = q('[data-registry-harness]');
  if (project === null || harness === null) throw new Error('expected project and harness choices');
  await choose(project, 'Demo');
  await choose(harness, 'Claude');
  await click(q('[data-public-review]'));
  await settle();
  expect(fake.calls.at(-1)?.body).toEqual({
    public: locator,
    target: { scope: 'project', projectRoot: '/work/demo', harness: 'claude' },
  });
  expect(text()).toContain(full);
  expect(text()).toContain('main, at commit aaaaaaa');
  expect(text()).toContain('# Entire skill');
  expect(text()).toContain('example · commit aaaaaaa');
  expect(text()).not.toContain(`example · version ${full}`);
  expect(text()).toContain('script.sh (executable in source)');
  expect(text()).toContain('echo all-lines');
  expect(q('[data-registry-install]')).not.toBeNull();
  await view.unmount();
});
