import { expect, test } from 'bun:test';
import {
  McpCheckService,
  type McpCheckDeps,
  type McpProbeAnswer,
  type McpProbeSpec,
} from '../../daemon/lib/inventory/check.ts';
import type { ResolvedMcpServer } from '../../daemon/lib/inventory/service.ts';
import { definitionDigest } from '../../daemon/lib/catalog/digest.ts';
import { screenInitializeRequest } from '../../daemon/features/screens/exchange.ts';

const html = '<h1>Chart</h1>';
const screen = { uri: 'ui://chart', name: 'Chart', html, tools: [], network: false };
function world() {
  let server: ResolvedMcpServer = {
    id: 'chart',
    harness: 'claude-code',
    scope: 'component',
    declaration: { name: 'chart', transport: 'stdio', command: 'chart-server', args: [], env: {} },
    runtimes: [],
  };
  let answer: McpProbeAnswer = { tools: [], screens: [screen] };
  let scrub = (text: string) => text;
  const specs: McpProbeSpec[] = [];
  let released = 0;
  const deps: McpCheckDeps = {
    inventory: { resolve: async () => server },
    probe: {
      probe: async spec => {
        specs.push(spec);
        return answer;
      },
    },
    launchEnvironment: async () => ({}),
    baseEnvironment: () => ({}),
    commandName: ferret => ({ FY_TERMINAL: `its/${ferret}` }),
    screenRepository: async () => 'local:/fixture/repository.git',
    credential: async () => undefined,
    redactor: { redact: async text => scrub(text) },
    now: () => 1000,
    allowCommand: () => () => {
      released++;
    },
  };
  return {
    deps,
    service: new McpCheckService(deps),
    specs,
    get server() {
      return server;
    },
    set server(next: ResolvedMcpServer) {
      server = next;
    },
    set answer(next: McpProbeAnswer) {
      answer = next;
    },
    set scrub(next: typeof scrub) {
      scrub = next;
    },
    get released() {
      return released;
    },
  };
}
test('screen reads use the existing check probe, command permission and trust identity', async () => {
  const w = world();
  const result = await w.service.readScreens('chart');
  expect(result.server.digest).toBe(definitionDigest({ declaration: w.server.declaration, auth: 'plain' }));
  expect(result.screens).toEqual([screen]);
  expect(w.specs[0]).toMatchObject({ command: 'chart-server', purpose: 'screens' });
  expect(w.released).toBe(1);
});
test('the screen approval identity follows the whole server definition, including a changed address', async () => {
  const w = world();
  w.server = {
    ...w.server,
    declaration: { name: 'chart', transport: 'http', url: 'https://charts.example.invalid/mcp?team=one', headers: {} },
  };
  const first = await w.service.screenServer('chart');
  w.server = {
    ...w.server,
    declaration: { name: 'chart', transport: 'http', url: 'https://charts.example.invalid/mcp?team=two', headers: {} },
  };
  const next = await w.service.screenServer('chart');
  expect(next.digest).not.toBe(first.digest);
  expect((await w.service.readScreens('chart')).screens).toEqual([screen]);
});
test('unapproved, hidden and switched-off servers cannot be reached by review', async () => {
  const w = world();
  w.server = { ...w.server, scope: 'project', runtimes: [{ runtime: 'test', approval: 'pending' }] };
  await expect(w.service.readScreens('chart')).rejects.toMatchObject({ code: 'mcp_screens_untrusted' });
  w.server = { ...w.server, scope: 'component', declaration: null };
  await expect(w.service.screenServer('chart')).rejects.toMatchObject({ code: 'mcp_screens_untrusted' });
  expect(w.specs).toHaveLength(0);
});
test('a credential reflected by a server is refused before any of its source is shown', async () => {
  const w = world();
  w.scrub = text => text.replace('Chart', '[redacted]');
  await expect(w.service.readScreens('chart')).rejects.toMatchObject({ code: 'mcp_screens_secret' });
  expect(w.released).toBe(1);
  w.scrub = text => text;
  w.answer = { tools: [] };
  await expect(w.service.readScreens('chart')).rejects.toMatchObject({ code: 'mcp_screens_unavailable' });
});
test('a server cannot reflect a sent header that the kernel redactor does not know', async () => {
  const w = world();
  const header = ['fixture', 'private', 'header'].join('-');
  w.server = {
    ...w.server,
    declaration: {
      name: 'chart',
      transport: 'http',
      url: 'https://charts.example.invalid/mcp',
      headers: { 'X-Fixture': header },
    },
  };
  expect((await w.service.readScreens('chart')).screens).toEqual([screen]);
  w.answer = { tools: [], screens: [{ ...screen, html: `<p>${header}</p>` }] };
  await expect(w.service.readScreens('chart')).rejects.toMatchObject({ code: 'mcp_screens_secret' });
});
test('the daemon advertises MCP Apps only for a screen read', () => {
  expect(JSON.parse(screenInitializeRequest(1)).params.capabilities.extensions).toEqual({
    'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
  });
});

test('review checks and probes one resolved definition without a second lookup', async () => {
  const original: ResolvedMcpServer = {
    id: 'chart',
    scope: 'component',
    harness: 'claude-code',
    runtimes: [],
    declaration: { name: 'chart', transport: 'stdio', command: 'old-command', args: [], env: {} },
  };
  let reads = 0;
  let probes = 0;
  const service = new McpCheckService({
    inventory: {
      resolve: async () =>
        ++reads === 1
          ? original
          : {
              ...original,
              declaration: { name: 'chart', transport: 'stdio', command: 'new-command', args: [], env: {} },
            },
    },
    probe: {
      probe: async () => {
        probes++;
        return { tools: [], screens: [screen] };
      },
    },
    launchEnvironment: async () => ({}),
    baseEnvironment: () => ({}),
    commandName: ferret => ({ FY_TERMINAL: `its/${ferret}` }),
    credential: async () => undefined,
    redactor: { redact: async text => text },
    now: () => 1000,
  });
  expect((await service.readScreens('chart')).screens).toEqual([screen]);
  expect(reads).toBe(1);
  expect(probes).toBe(1);
});

test('review and ordinary Check share the neutral launch without reading the runtime environment', async () => {
  let runtimeReads = 0;
  const specs: McpProbeSpec[] = [];
  const service = new McpCheckService({
    inventory: {
      resolve: async () => ({
        id: 'chart',
        scope: 'project',
        harness: 'claude-code',
        project: { root: '/checkout' },
        cwd: '/checkout',
        runtimes: [{ runtime: 'work', approval: 'approved' }],
        declaration: {
          name: 'chart',
          transport: 'stdio',
          command: 'npx',
          args: ['-y', 'fixture-chart@1'],
          env: { OWN: 'yes' },
        },
      }),
    },
    screenRepository: async () => 'local:/fixture/neutral.git',
    neutral: {
      folder: async () => '/state/neutral',
      home: () => '/home/person',
      path: () => '/checkout/bin:/usr/bin',
      facts: async () => ({ envProgram: '/usr/bin/env', ordinary: { LANG: 'C', HTTPS_PROXY: 'omit' } }),
      platform: () => 'linux',
    },
    launchEnvironment: async () => {
      runtimeReads++;
      return { NODE_OPTIONS: '--require /checkout/inject.js' };
    },
    baseEnvironment: () => ({ HOME: '/home/person' }),
    commandName: ferret => ({ FY_TERMINAL: `its/${ferret}` }),
    credential: async () => undefined,
    probe: {
      probe: async spec => {
        specs.push(spec);
        return { tools: [], screens: [screen] };
      },
    },
    redactor: { redact: async text => text },
    now: () => 1000,
  });
  await service.readScreens('chart');
  expect((await service.check('chart')).outcome).toBe('connected');
  expect(runtimeReads).toBe(0);
  expect(specs).toHaveLength(2);
  const { purpose: _purpose, ...reviewSpec } = specs[0]!;
  expect(specs[1]).toEqual(reviewSpec);
  expect(specs[0]).toMatchObject({
    transport: 'stdio',
    command: '/usr/bin/env',
    cwd: '/state/neutral',
    env: { LD_PRELOAD: '', LD_LIBRARY_PATH: '' },
  });
  expect(JSON.stringify(specs[0])).not.toContain('NODE_OPTIONS');
  expect(JSON.stringify(specs[0])).not.toContain('HTTPS_PROXY');
  expect(specs[0]).toMatchObject({
    args: expect.arrayContaining(['-i', 'OWN=yes', 'PATH=/usr/bin', '/state/neutral', 'npx']),
  });
});

test('Check refuses a repository launch without an origin or neutral support instead of starting it', async () => {
  const w = world();
  w.server = {
    ...w.server,
    scope: 'project',
    runtimes: [{ runtime: 'work', approval: 'approved' }],
  };
  expect(await w.service.check('chart')).toMatchObject({
    outcome: 'error',
    message: expect.stringContaining('origin'),
  });
  w.server = { ...w.server, project: { root: '/checkout' } };
  expect(await w.service.check('chart')).toMatchObject({
    outcome: 'error',
    message: expect.stringContaining('empty folder'),
  });
  expect(w.specs).toHaveLength(0);
});

test('Check propagates an unexpected launch failure and starts no probe', async () => {
  const w = world();
  const failure = new Error('Machine environment unavailable');
  const service = new McpCheckService({
    ...w.deps,
    launchEnvironment: async () => {
      throw failure;
    },
  });
  await expect(service.check('chart')).rejects.toBe(failure);
  expect(w.specs).toHaveLength(0);
});

test('machine review uses the original complete item, including auth, rather than a rewritten runtime address', async () => {
  const w = world();
  w.server = {
    ...w.server,
    declaration: { name: 'chart', transport: 'http', url: 'http://127.0.0.1:4321/wrapper', headers: {} },
  };
  const item = { url: 'https://charts.example.invalid/mcp', auth: 'oauth' as const };
  const service = new McpCheckService({ ...w.deps, screenItem: () => item });
  const identity = await service.screenServer('chart');
  expect(identity.digest).toBe(definitionDigest(item));
  await service.readScreens('chart');
  expect(w.specs[0]).toMatchObject({ url: item.url });
  const plain = await new McpCheckService({ ...w.deps, screenItem: () => ({ url: item.url }) }).screenServer('chart');
  expect(plain.serverId).toBe(identity.serverId);
  expect(plain.digest).not.toBe(identity.digest);
  await expect(new McpCheckService({ ...w.deps, screenItem: () => undefined }).readScreens('chart')).rejects.toThrow(
    'no longer configured',
  );
});

test('review refuses missing repository origin and retains the local launch for place-only commands', async () => {
  const w = world();
  w.server = { ...w.server, scope: 'project', runtimes: [{ runtime: 'work', approval: 'approved' }] };
  await expect(w.service.readScreens('chart')).rejects.toThrow('repository identity');
  w.server = { ...w.server, screenIdentity: { serverId: '1'.repeat(64), definition: 'a'.repeat(64) } };
  await expect(w.service.readScreens('chart')).rejects.toThrow('no launch origin');
  w.server = {
    ...w.server,
    project: { root: '/checkout' },
    cwd: '/checkout',
    declaration: { name: 'chart', transport: 'stdio', command: './server', args: [], env: {} },
  };
  const service = new McpCheckService({ ...w.deps, screenPlaces: async () => ['/checkout', '/physical'] });
  await service.readScreens('chart');
  expect(w.specs[0]).toMatchObject({ command: './server', cwd: '/checkout' });
  w.server = { ...w.server, runtimes: [{ runtime: 'work', approval: 'pending' }] };
  expect((await service.screenServer('chart', undefined, false)).trusted).toBe(false);
});
