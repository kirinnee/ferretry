import { describe, expect, test } from 'bun:test';
import {
  EMPTY_MCP_CATALOG_STATE,
  McpCatalogStateFileSchema,
  type McpCatalogStateFile,
} from '../../contract/catalog-state.ts';
import { MCP_SCREEN_LIMITS } from '../../contract/screens.ts';
import { McpScreens, type ScreenServer } from '../../daemon/features/screens/service.ts';
import { screenHash, readScreenResources, type ScreenSource } from '../../daemon/features/screens/exchange.ts';
import { screenHtmlRefusal } from '../../daemon/features/screens/html-policy.ts';
import { screenRoutes } from '../../daemon/features/screens/routes.ts';
import { screenRouteDescriptors } from '../../manifest/screens.ts';
import type { CallContext } from '@ferretry/kernel/contract';

const source = (html = '<h1>Chart</h1>'): ScreenSource => ({
  uri: 'ui://chart',
  name: 'Chart',
  html,
  tools: ['chart'],
  network: false,
});
function world() {
  let now = 1_000;
  let state: McpCatalogStateFile = { ...EMPTY_MCP_CATALOG_STATE, screens: {} };
  let server: ScreenServer = { id: 'charts', name: 'Charts', digest: 'a'.repeat(64), source: 'This machine' };
  let screens = [source()];
  let available = true;
  let scans = 0;
  let saveFailed = false;
  const service = new McpScreens({
    now: () => now,
    refusal: async html => {
      scans++;
      return await screenHtmlRefusal(html);
    },
    reader: {
      resolve: async () => server,
      read: async () => ({ server, screens }),
      forUse: async () => (available ? server : undefined),
    },
    state: {
      read: async () => state,
      update: async change => {
        if (saveFailed) throw new Error('fixture storage is read-only');
        const result = change(state);
        if (result.file !== undefined) state = result.file;
        return result.result;
      },
    },
  });
  return {
    service,
    get scans() {
      return scans;
    },
    set saveFailed(value: boolean) {
      saveFailed = value;
    },
    get state() {
      return state;
    },
    get server() {
      return server;
    },
    set server(next: ScreenServer) {
      server = next;
    },
    set screens(next: ScreenSource[]) {
      screens = next;
    },
    set now(value: number) {
      now = value;
    },
    set available(value: boolean) {
      available = value;
    },
  };
}
const approval = (review: Awaited<ReturnType<McpScreens['read']>>) => ({
  id: review.id,
  snapshot: review.snapshot,
  pins: Object.fromEntries(review.screens.map(screen => [screen.uri, screen.sha256])),
});

describe('screen approval belongs to the existing catalog', () => {
  test('a document from before screens has none approved', () => {
    const { screens: _screens, ...before } = EMPTY_MCP_CATALOG_STATE;
    expect(McpCatalogStateFileSchema.parse(before).screens).toEqual({});
  });
  test('a read stores nothing; one yes pins exact daemon bytes and turns screens on atomically', async () => {
    const w = world();
    const review = await w.service.read('charts');
    expect(w.state.screens).toEqual({});
    expect(review.screens[0]).toMatchObject({ html: source().html, sha256: screenHash(source().html), bytes: 14 });
    await w.service.approve(approval(review));
    expect(w.state.screens[w.server.digest]).toMatchObject({
      on: true,
      pins: { 'ui://chart': screenHash(source().html) },
    });
    await expect(w.service.approve(approval(review))).rejects.toThrow('expired');
  });
  test('caller hashes cannot replace the snapshot, and a changed definition needs a new read', async () => {
    const w = world();
    const review = await w.service.read('charts');
    await expect(w.service.approve({ ...approval(review), pins: { 'ui://chart': 'b'.repeat(64) } })).rejects.toThrow(
      'hashes',
    );
    w.server = { ...w.server, digest: 'c'.repeat(64) };
    await expect(w.service.approve(approval(review))).rejects.toThrow('server changed');
    expect(w.state.screens).toEqual({});
  });
  test('an expired or differently scoped snapshot cannot approve', async () => {
    const w = world();
    const review = await w.service.read('charts', 'ferret-one');
    await expect(w.service.approve(approval(review))).rejects.toThrow('expired');
    w.now = 1_000 + MCP_SCREEN_LIMITS.snapshotMs;
    await expect(w.service.approve({ ...approval(review), ferretId: 'ferret-one' })).rejects.toThrow('expired');
  });
  test('a refused screen remains readable and none of that set can be approved', async () => {
    const w = world();
    w.screens = [source('<script src="https://scripts.example.invalid/chart.js"></script>')];
    const review = await w.service.read('charts');
    expect(review.screens[0]?.refusal).toContain('loads scripts');
    expect(review.screens[0]?.html).toContain('scripts.example.invalid');
    await expect(w.service.approve(approval(review))).rejects.toThrow('refused');
    w.screens = [{ ...source(), network: true }];
    expect((await w.service.read('charts')).screens[0]?.refusal).toContain('network');
  });
  test('count, duplicate resources, byte size and snapshot count are bounded', async () => {
    const w = world();
    w.screens = Array.from({ length: 17 }, (_, index) => ({ ...source(), uri: `ui://${index}` }));
    await expect(w.service.read('charts')).rejects.toThrow('16');
    w.screens = [source(), source()];
    await expect(w.service.read('charts')).rejects.toThrow('twice');
    w.screens = [source('x'.repeat(MCP_SCREEN_LIMITS.bytes + 1))];
    await expect(w.service.read('charts')).rejects.toThrow('2 MiB');
    w.screens = [source()];
    const first = await w.service.read('charts');
    for (let index = 0; index < MCP_SCREEN_LIMITS.snapshots; index++) await w.service.read('charts');
    await expect(w.service.approve(approval(first))).rejects.toThrow('expired');
    w.now = 1_000 + MCP_SCREEN_LIMITS.snapshotMs;
    expect((await w.service.read('charts')).screens).toHaveLength(1);
  });
});

test('inert HTML parsing refuses external executable dependencies, preserves inline screens', async () => {
  for (const html of [
    '<SCRIPT SRC=/script.js></SCRIPT>',
    '<script type="importmap">{}</script>',
    '<script type="module">import "./chart.js"</script>',
  ])
    expect(await screenHtmlRefusal(html)).toContain('cannot be approved');
  expect(await screenHtmlRefusal('<script>document.body.textContent="Chart"</script>')).toBeUndefined();
  expect(await screenHtmlRefusal('<!-- <script src="ignored.js"></script> --><h1>Chart</h1>')).toBeUndefined();
  expect(
    await screenHtmlRefusal(
      '<script>/* import("ignored") */ const word="import importScripts()"; const re=/import/;</script>',
    ),
  ).toBeUndefined();
  expect(await screenHtmlRefusal('<script type="application/json">{"word":"import"}</script>')).toBeUndefined();
  expect(
    await screenHtmlRefusal(
      '<script>const address="https://example.invalid/x.js"; import(address); importScripts(address);</script>',
    ),
  ).toBeUndefined();
  expect(await screenHtmlRefusal('<script>import("https://example.invalid/x.js")</script>')).toContain(
    'cannot be approved',
  );
});

test('changed bytes turn screens off until a fresh allow, with no repeat import scan in the gate', async () => {
  const w = world();
  await w.service.approve(approval(await w.service.read('charts')));
  const use = {
    ferretId: 'f1',
    server: 'Charts',
    resourceUri: 'ui://chart',
    html: source().html,
    sha256: screenHash(source().html),
  };
  expect(await w.service.allowed(use)).toEqual({ allowed: true });
  expect(w.scans).toBe(1);
  const changed = source('<h1>New chart</h1>');
  const nextUse = { ...use, html: changed.html, sha256: screenHash(changed.html) };
  expect(await w.service.allowed(nextUse)).toEqual({
    allowed: false,
    reason: 'This screen changed since you approved it.',
  });
  expect((await w.service.status('charts')).servers[0]).toMatchObject({ on: false, changed: true });
  await expect(w.service.switch('charts', true)).rejects.toThrow('Review and allow');
  w.screens = [changed];
  await w.service.approve(approval(await w.service.read('charts')));
  expect((await w.service.status('charts')).servers[0]).toMatchObject({ on: true, changed: false });
  expect(await w.service.allowed(nextUse)).toEqual({ allowed: true });
  expect(w.scans).toBe(2);
});

test('an off-write failure still keeps a changed screen refused until fresh approval', async () => {
  const w = world();
  await w.service.approve(approval(await w.service.read('charts')));
  w.saveFailed = true;
  const use = {
    ferretId: 'f1',
    server: 'Charts',
    resourceUri: 'ui://chart',
    html: source().html,
    sha256: screenHash(source().html),
  };
  expect((await w.service.allowed({ ...use, html: `${use.html} ` })).allowed).toBe(false);
  expect(w.state.screens[w.server.digest]?.on).toBe(true);
  expect((await w.service.status('charts')).servers[0]).toMatchObject({ on: false, changed: true });
  expect((await w.service.allowed(use)).allowed).toBe(false);
  w.saveFailed = false;
  await w.service.approve(approval(await w.service.read('charts')));
  expect((await w.service.allowed(use)).allowed).toBe(true);
  w.screens = [];
  await expect(w.service.approve(approval(await w.service.read('charts')))).rejects.toThrow('no screens');
});

test('the resource read is this daemon’s own MCP session and never a tools/call', async () => {
  const calls: string[] = [];
  const screens = await readScreenResources(async raw => {
    const request = JSON.parse(raw);
    calls.push(request.method);
    if (request.method === 'tools/list')
      return { tools: [{ name: 'chart', _meta: { ui: { resourceUri: 'ui://chart' } } }] };
    if (request.method === 'resources/list')
      return { resources: [{ uri: 'ui://chart', name: 'Chart' }, { uri: 'file://not-a-screen' }] };
    return { contents: [{ uri: 'ui://chart', mimeType: 'text/html;profile=mcp-app', text: source().html }] };
  });
  expect(screens).toEqual([source()]);
  expect(calls).toEqual(['tools/list', 'resources/list', 'resources/read']);
});

test('the review and yes use the check and server-switch capability gates and accept no agent caller', () => {
  expect(screenRouteDescriptors.map(route => route.caller)).toEqual(['person', 'person', 'person', 'person']);
  expect(screenRouteDescriptors.map(route => route.capability?.axis)).toEqual(['use', 'configure', 'use', 'configure']);
});

test('screens start off, require pins to turn on, and one server never borrows another server’s approval', async () => {
  const w = world();
  expect((await w.service.status('charts')).servers[0]?.on).toBe(false);
  expect(await w.service.status(undefined, 'unknown')).toEqual({ servers: [] });
  await expect(w.service.switch('charts', true)).rejects.toThrow('Review and approve');
  await w.service.approve(approval(await w.service.read('charts')));
  await w.service.switch('charts', true);
  expect((await w.service.status('charts')).servers[0]).toMatchObject({ on: true, approved: true });
  const original = w.server;
  w.server = { ...original, digest: 'b'.repeat(64), name: 'Other server' };
  expect((await w.service.status('charts')).servers[0]?.on).toBe(false);
  await expect(w.service.switch('charts', true)).rejects.toThrow('Review and approve');
  w.server = { ...original, trusted: false };
  await expect(w.service.switch('charts', true)).rejects.toThrow('Approve and turn on');
  await w.service.switch('charts', false);
  expect((await w.service.status('charts')).servers[0]?.on).toBe(false);
});

test('routes reject oversized/bad JSON and do not leak failures from the read transport', async () => {
  const w = world();
  const routes = screenRoutes(w.service);
  const call = (body: unknown) => ({ request: { text: async () => JSON.stringify(body) } }) as unknown as CallContext;
  await expect(routes['POST /v1/mcp/screens/read'](call({}))).rejects.toMatchObject({ status: 400 });
  const bad = { request: { text: async () => 'not JSON' } } as unknown as CallContext;
  await expect(routes['POST /v1/mcp/screens/read'](bad)).rejects.toMatchObject({ status: 400 });
  expect(await routes['POST /v1/mcp/screens/read'](call({ id: 'charts' }))).toBeDefined();
});

test('screen status is a body-free GET read and rejects ambiguous query parameters', async () => {
  const w = world();
  const before = w.state;
  const routes = screenRoutes(w.service);
  const call = (entries: [string, string[]][]) =>
    ({
      request: {
        query: new Map(entries),
        text: async () => {
          throw new Error('A passive read must not read a request body.');
        },
      },
    }) as unknown as CallContext;
  const response = await routes['GET /v1/mcp/screens/status'](call([['id', ['charts']]]));
  expect(JSON.parse(response.body as string)).toEqual({
    servers: [{ server: 'Charts', on: false, approved: false, changed: false }],
  });
  expect(w.state).toBe(before);
  await expect(routes['GET /v1/mcp/screens/status'](call([]))).rejects.toMatchObject({ status: 400 });
  await expect(routes['GET /v1/mcp/screens/status'](call([['id', ['charts', 'other']]]))).rejects.toMatchObject({
    status: 400,
  });
});
