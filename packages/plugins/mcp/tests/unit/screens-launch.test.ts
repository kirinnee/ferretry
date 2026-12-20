import { expect, test } from 'bun:test';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import {
  EMPTY_MCP_CATALOG_STATE,
  type McpCatalogStateFile,
  type McpItem,
  mcpOAuthSecretNames,
} from '../../contract/index.ts';
import { machineScreenBinding, repoScreenBinding } from '../../daemon/features/screens/identity.ts';
import { ScreenLaunchBindings } from '../../daemon/features/screens/launch.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';
import type { LiveCatalog } from '../../daemon/lib/catalog/service.ts';
import { repoIdentity } from '../../daemon/lib/catalog/repo-identity.ts';
import { definitionDigest } from '../../daemon/lib/catalog/digest.ts';
import { mergeCatalog } from '../../daemon/lib/catalog/merge.ts';
import type { RepoServer } from '../../daemon/lib/catalog/repo-servers.ts';
import type { McpDeclaration } from '../../daemon/lib/inventory/declarations.ts';

function storage() {
  let file: McpCatalogStateFile = { ...EMPTY_MCP_CATALOG_STATE, screenBindings: {} };
  let broken = false;
  const warnings: string[] = [];
  const changes: McpCatalogStateFile[] = [];
  const state = {
    read: async () => file,
    update: async <T>(
      change: (before: McpCatalogStateFile) => { file?: McpCatalogStateFile; result: T },
    ): Promise<T> => {
      if (broken) throw new Error('fixture storage is unavailable');
      const changed = change(file);
      if (changed.file !== undefined) file = changed.file;
      return changed.result;
    },
  };
  return {
    state,
    warnings,
    changes,
    recorder: new ScreenLaunchBindings({
      state,
      warn: id => warnings.push(id),
      changed: () => changes.push(structuredClone(file)),
    }),
    get file() {
      return file;
    },
    set broken(next: boolean) {
      broken = next;
    },
  };
}
const spec = {
  ferret: 'f1',
  name: 'one',
  role: 'lead',
  harness: 'claude-code',
  runtime: 'work',
  folder: '/work',
  home: '/homes/f1',
  instructions: [],
} as unknown as Omit<LaunchSpec, 'parts'>;
const repo = (name: string, declaration: McpDeclaration): RepoServer => ({
  repo: { name, root: `/work/${name}` },
  file: `/work/${name}/.mcp.json`,
  format: 'json',
  declaration,
  digest: definitionDigest(declaration),
});

const identityOf = (server: RepoServer) =>
  repoScreenBinding(repoIdentity({ common: server.repo.root }).key, server.declaration.name, server.digest);

test('real launch composition binds plain, wrapped-address, neutral-command and repository servers by their original identities', async () => {
  const w = storage();
  const address = 'https://charts.example.test/mcp';
  const items = new Map<string, McpItem>([
    ['plain', { command: '/usr/bin/plain' }],
    ['charts', { url: address, auth: 'oauth' }],
  ]);
  const command = repo('one', {
    name: 'command',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'fixture-chart@1.0.0'],
    env: {},
  });
  const remote = repo('two', { name: 'remote', transport: 'http', url: 'https://repo.example.test/mcp', headers: {} });
  const live: LiveCatalog = {
    items,
    repo: [
      { name: 'command', server: command, screenIdentity: identityOf(command), neutral: true, places: ['/work/one'] },
      { name: 'remote', server: remote, screenIdentity: identityOf(remote), neutral: false, places: ['/work/two'] },
    ],
    blocked: [],
  };
  const composer = new McpLaunchParts({
    client: 'fy',
    items: () => items,
    catalog: { live: async () => live },
    held: async () => new Set([mcpOAuthSecretNames('charts', address).access]),
    renewal: { refreshForLaunch: async () => undefined },
    mcpFormat: () => 'json',
    layered: async () => new Set(items.keys()),
    wrappers: { endpoint: async () => 'http://127.0.0.1:4567/wrapped' },
    neutral: {
      folder: async () => '/state/neutral',
      home: () => '/home/person',
      path: () => '/usr/bin',
      facts: async () => ({ envProgram: '/usr/bin/env', ordinary: {} }),
      platform: () => 'linux',
    },
    bindScreens: (ferret, bindings) => w.recorder.record(ferret, bindings),
  });
  const parts = await composer.parts(spec);
  expect(parts.find(part => part.kind === 'mcp' && part.name === 'charts')).toMatchObject({
    config: { url: 'http://127.0.0.1:4567/wrapped' },
  });
  expect(parts.find(part => part.kind === 'mcp' && part.name === 'command')).toMatchObject({
    config: { command: expect.not.stringContaining('npx') },
  });
  expect(w.file.screenBindings.f1).toEqual({
    plain: machineScreenBinding('plain', items.get('plain') as McpItem),
    charts: machineScreenBinding('charts', items.get('charts') as McpItem),
    command: identityOf(command),
    remote: identityOf(remote),
  });
  const original = { ...w.file.screenBindings.f1 };
  items.set('charts', { url: 'https://changed.example.test/mcp' });
  await composer.bindings(spec);
  expect(w.file.screenBindings.f1).toEqual(original);
  const restarted = new ScreenLaunchBindings({ state: w.state, warn: id => w.warnings.push(id) });
  expect(await restarted.identity('f1', 'charts')).toBe(original.charts);
});

test('real layer merging binds the surviving same-name server and keeps repository prefixes distinct', async () => {
  const w = storage();
  const personal = new Map<string, McpItem>([['same', { command: '/personal/server' }]]);
  const global = new Map<string, McpItem>([['same', { command: '/global/server' }]]);
  const one = repo('one', { name: 'show', transport: 'stdio', command: '/one/show', args: [], env: {} });
  const two = repo('two', { name: 'show', transport: 'stdio', command: '/two/show', args: [], env: {} });
  const merged = mergeCatalog({ personal, global, repo: [one, two], approved: () => true, off: () => false });
  const live: LiveCatalog = {
    items: new Map(
      merged.flatMap(entry =>
        entry.state === 'live' && entry.item !== undefined ? [[entry.name, entry.item] as const] : [],
      ),
    ),
    repo: merged.flatMap(entry =>
      entry.state === 'live' && entry.repoServer !== undefined
        ? [
            {
              name: entry.name,
              server: entry.repoServer,
              screenIdentity: identityOf(entry.repoServer),
              neutral: false,
              places: [entry.repoServer.repo.root],
            },
          ]
        : [],
    ),
    blocked: [],
  };
  const composer = new McpLaunchParts({
    client: 'fy',
    items: () => personal,
    catalog: { live: async () => live },
    held: async () => new Set(),
    renewal: { refreshForLaunch: async () => undefined },
    mcpFormat: () => 'json',
    layered: async () => new Set(personal.keys()),
    bindScreens: (ferret, bindings) => w.recorder.record(ferret, bindings),
  });
  await composer.parts(spec);
  expect(w.file.screenBindings.f1).toEqual({
    same: machineScreenBinding('same', { command: '/personal/server' }),
    'one-show': identityOf(one),
    'two-show': identityOf(two),
  });
});

test('binding write failure lets the launch proceed, refuses screens, retries invalidation, and prune removes only deleted/archived ferrets', async () => {
  const w = storage();
  await w.recorder.record('f1', { charts: { serverId: '1'.repeat(64), definition: 'a'.repeat(64) } });
  expect(w.changes.map(file => file.screenBindings.f1)).toEqual([
    { charts: { serverId: '1'.repeat(64), definition: 'a'.repeat(64) } },
  ]);
  w.broken = true;
  await w.recorder.record('f1', { charts: { serverId: '1'.repeat(64), definition: 'b'.repeat(64) } });
  expect(await w.recorder.identity('f1', 'charts')).toBeUndefined();
  expect(w.warnings).toContain('f1');
  expect(w.changes).toHaveLength(1);
  w.broken = false;
  await w.recorder.retry();
  expect(w.file.screenBindings.f1).toBeUndefined();
  await w.recorder.record('f1', { charts: { serverId: '1'.repeat(64), definition: 'b'.repeat(64) } });
  await w.recorder.record('ended', { charts: { serverId: '1'.repeat(64), definition: 'c'.repeat(64) } });
  await w.recorder.record('archived', { charts: { serverId: '1'.repeat(64), definition: 'd'.repeat(64) } });
  await w.recorder.prune(new Set(['f1', 'ended']));
  expect(Object.keys(w.file.screenBindings)).toEqual(['f1', 'ended']);
  await w.recorder.forget('f1');
  expect(w.file.screenBindings.f1).toBeUndefined();
});

test('auth changes revise one machine identity, while distinct project origins cannot share an approval', () => {
  const plain = machineScreenBinding('charts', { url: 'https://charts.example.invalid/mcp' });
  const signedIn = machineScreenBinding('charts', { url: 'https://charts.example.invalid/mcp', auth: 'oauth' });
  expect(plain.serverId).toBe(signedIn.serverId);
  expect(plain.definition).not.toBe(signedIn.definition);
  expect(repoScreenBinding('github.com/fixture/one', 'charts', plain.definition).serverId).not.toBe(
    repoScreenBinding('github.com/fixture/two', 'charts', plain.definition).serverId,
  );
});

test('repository origin survives worktrees and clones but changes when a folder holds another repository', () => {
  const main = repoIdentity({ common: '/work/app/.git', origin: 'git@github.com:fixture/one.git', top: '/work/app' });
  const worktree = repoIdentity({
    common: '/work/app/.git',
    origin: 'https://github.com/fixture/one.git',
    top: '/trees/branch',
  });
  const clone = repoIdentity({
    common: '/other/app/.git',
    origin: 'https://github.com/fixture/one',
    top: '/other/app',
  });
  const reused = repoIdentity({
    common: '/work/app/.git',
    origin: 'https://github.com/fixture/two.git',
    top: '/work/app',
  });
  const bind = (key: string) => repoScreenBinding(key, 'chart', 'a'.repeat(64));
  expect(bind(worktree.key)).toEqual(bind(main.key));
  expect(bind(clone.key)).toEqual(bind(main.key));
  expect(bind(reused.key).serverId).not.toBe(bind(main.key).serverId);
  expect(repoIdentity({ common: '/work/app/.git' }).key).toBe('local:/work/app/.git');
});

test('a repository entry without its resolved identity cannot borrow the same-name machine approval', async () => {
  const { screenBindingsOf } = await import('../../daemon/features/screens/launch.ts');
  const server = repo('one', { name: 'chart', transport: 'stdio', command: 'npx', args: [], env: {} });
  const bound = screenBindingsOf(
    [{ kind: 'mcp', name: 'chart', config: { command: 'npx' } }],
    new Map([['chart', { command: 'machine' }]]),
    [{ name: 'chart', server, neutral: true, places: ['/work/one'] }],
  );
  expect(bound).toEqual({});
});
