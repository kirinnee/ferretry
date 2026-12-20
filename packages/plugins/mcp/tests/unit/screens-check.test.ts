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
    credential: async () => undefined,
    redactor: { redact: async text => scrub(text) },
    now: () => 1000,
    allowCommand: () => () => {
      released++;
    },
  };
  return {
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
  expect(result.server.digest).toBe(definitionDigest(w.server.declaration));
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

test('a definition changed between resolving it and opening the transport is never mixed into a review', async () => {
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
    credential: async () => undefined,
    redactor: { redact: async text => text },
    now: () => 1000,
  });
  await expect(service.readScreens('chart')).rejects.toMatchObject({ code: 'mcp_screens_changed' });
  expect(probes).toBe(0);
});
