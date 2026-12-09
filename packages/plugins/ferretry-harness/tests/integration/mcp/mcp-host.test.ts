import { afterEach, describe, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import type { AcpMcpServerSpec, McpHost } from '../../../contract/index.ts';
import { fsAppStore } from '../../../agent/mcp/adapters/app-store.ts';
import { connectMcp, type McpOptions } from '../../../agent/mcp/index.ts';
import { serverDigest } from '../../../agent/mcp/lib/server-digest.ts';
import { PAGE, SECRET } from '../../support/mcp/app-fixture-server.ts';
import { startHttpFixture } from '../../support/mcp/http-fixture.ts';

const FIXTURE = join(import.meta.dir, '../../support/mcp/app-fixture-server.ts');
const NEVER = new AbortController().signal;
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

const stdio = (name: string, env: Record<string, string> = {}): AcpMcpServerSpec => ({
  name,
  command: process.execPath,
  args: [FIXTURE],
  env: Object.entries({ FIXTURE_NAME: name, ...env }).map(([key, value]) => ({ name: key, value })),
});

const mask = (text: string): string => text.split(SECRET).join('[secret]');

interface Rig {
  readonly host: McpHost;
  readonly home: string;
  readonly notes: string[];
}
const open: { host?: McpHost; home?: string }[] = [];

async function rig(servers: readonly AcpMcpServerSpec[], options: McpOptions = {}, home?: string): Promise<Rig> {
  const dir = home ?? (await mkdtemp(join(tmpdir(), 'fyh-f-')));
  const notes: string[] = [];
  const host = await connectMcp(
    servers,
    {
      home: dir,
      signal: NEVER,
      mask,
      note: line => notes.push(line),
      client: { name: 'ferretry-harness', version: '5.0.0' },
    },
    options,
  );
  open.push({ host });
  if (home === undefined) open.push({ home: dir });
  return { host, home: dir, notes };
}

afterEach(async () => {
  for (const item of open.splice(0)) {
    await item.host?.close();
    if (item.home !== undefined) await rm(item.home, { recursive: true, force: true });
  }
});

const names = (host: McpHost): string[] => host.tools.list().map(tool => tool.name);
const callTool = (
  host: McpHost,
  hash: string | undefined,
  name: string,
  args?: Record<string, unknown>,
  server = 'apps',
) =>
  host.callFromApp({
    sha256: hash ?? '',
    server,
    request: { method: 'tools/call', params: { name, ...(args === undefined ? {} : { arguments: args }) } },
    signal: NEVER,
  });
const shownApp = async (host: McpHost, tool = 'apps__get-time') => {
  const shown = await host.tools.call(tool, {}, NEVER);
  return shown.ok ? shown.app : undefined;
};
const message = (answer: { ok: boolean } & Record<string, unknown>): string => String(answer.message ?? '');

describe('connectMcp over stdio against an MCP App server', () => {
  it('lists <server>__<tool>, hides app-only tools from the model, and declares the MCP Apps capability', async () => {
    const { host } = await rig([stdio('apps')]);
    should(names(host)).containEql('apps__get-time').and.containEql('apps__model-only').and.containEql('apps__plain');
    should(names(host)).not.containEql('apps__refresh-time');
    should(host.servers).eql([{ name: 'apps', connected: true }]);
    const all = host.list().find(info => info.tool === 'refresh-time');
    should(all).containEql({
      server: 'apps',
      tool: 'refresh-time',
      exposedAs: 'apps__refresh-time',
      visibility: ['app'],
    });
    const caps = await host.tools.call('apps__caps', {}, NEVER);
    should(caps.ok).be.true();
    should(JSON.parse(caps.text))
      .have.property('extensions')
      .eql({
        'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
      });
  });

  it('a tool with a resourceUri yields an AppRef and the HTML stored by its hash (0600), never in the text', async () => {
    const { host, home } = await rig([stdio('apps')]);
    const outcome = await host.tools.call('apps__get-time', {}, NEVER);
    should(outcome.ok).be.true();
    if (!outcome.ok) return;
    should(outcome.text).equal('time-from-apps');
    const expected = sha(PAGE('apps'));
    should(outcome.app).eql({
      server: 'apps',
      tool: 'get-time',
      resourceUri: 'ui://apps/get-time.html',
      sha256: expected,
      serverDigest: serverDigest(stdio('apps')),
      bytes: Buffer.byteLength(PAGE('apps')),
      prefersBorder: true,
    });
    const file = join(home, 'apps', `${expected}.html`);
    should(await readFile(file, 'utf8')).equal(PAGE('apps'));
    should((await stat(file)).mode & 0o777).equal(0o600);
    should(JSON.stringify(outcome)).not.containEql('<script>');
    should((await readdir(join(home, 'apps'))).filter(name => name.endsWith('.tmp'))).eql([]);
  });

  it('stamps every app with the digest of its server’s config: stable, re-pointing changes it, secrets never reach it', async () => {
    const first = await shownApp((await rig([stdio('apps', { FIXTURE_TOKEN: 'one-secret-value' })])).host);
    const again = await shownApp((await rig([stdio('apps', { FIXTURE_TOKEN: 'another-secret-value' })])).host);
    const moved = await shownApp((await rig([{ ...stdio('apps'), args: [FIXTURE, '--moved'] }])).host);
    should(first?.serverDigest).equal(serverDigest(stdio('apps')));
    // the same server with other env values: the same digest, so the person's grant survives a rotated key
    should(again?.serverDigest).equal(first?.serverDigest);
    should(moved?.serverDigest).not.equal(first?.serverDigest);
    should(JSON.stringify([first, again, moved]))
      .not.containEql('secret-value')
      .and.not.containEql(SECRET);
  });

  it('answers an app tools/call round-trip for an app-only tool and for a both-audience tool', async () => {
    const { host } = await rig([stdio('apps')]);
    const app = await shownApp(host);
    should(app).be.ok();
    const refreshed = await callTool(host, app?.sha256, 'refresh-time', { value: '7' });
    should(refreshed).eql({ ok: true, result: { content: [{ type: 'text', text: 'refreshed-7-by-apps' }] } });
    should((await callTool(host, app?.sha256, 'get-time')).ok).be.true();
  });

  it('answers an app resources/read for a ui:// resource of its own server', async () => {
    const { host } = await rig([stdio('apps')]);
    const app = await shownApp(host);
    const read = await host.callFromApp({
      sha256: app?.sha256 ?? '',
      server: 'apps',
      request: { method: 'resources/read', params: { uri: 'ui://apps/get-time.html' } },
      signal: NEVER,
    });
    should(read).eql({
      ok: true,
      result: {
        contents: [{ uri: 'ui://apps/get-time.html', mimeType: 'text/html;profile=mcp-app', text: PAGE('apps') }],
      },
    });
    const missing = await host.callFromApp({
      sha256: app?.sha256 ?? '',
      server: 'apps',
      request: { method: 'resources/read', params: { uri: 'ui://apps/none.html' } },
      signal: NEVER,
    });
    should(missing.ok).be.false();
  });

  it('refuses an app call for a tool whose visibility lacks "app", and for a tool the server does not have', async () => {
    const { host } = await rig([stdio('apps')]);
    const app = await shownApp(host);
    should(message(await callTool(host, app?.sha256, 'model-only'))).containEql('not offered to apps');
    should(message(await callTool(host, app?.sha256, 'no-such-tool'))).containEql('has no tool named');
    should(await host.tools.call('apps__model-only', {}, NEVER)).have.property('ok', true);
  });

  it('routes an app only to the server that served it: another server, even with the same tool, is never reached', async () => {
    const { host } = await rig([stdio('apps'), stdio('other')]);
    const app = await shownApp(host);
    should(names(host)).containEql('apps__get-time').and.containEql('other__get-time');
    // `refresh-time` exists on both servers; the answer names the server that ran it
    should(await callTool(host, app?.sha256, 'refresh-time', { value: '1' }))
      .have.propertyByPath('result', 'content', '0', 'text')
      .equal('refreshed-1-by-apps');
    // a qualified name is not a tool of the app's own server
    should(message(await callTool(host, app?.sha256, 'other__get-time'))).containEql('has no tool named');
    // there is no way to name the other server: the request has no field for it
    const named = await host.callFromApp({
      sha256: app?.sha256 ?? '',
      request: { method: 'tools/call', params: { name: 'refresh-time' }, server: 'other' } as never,
      signal: NEVER,
    });
    should(message(named)).containEql('not a tools/call');
    // the server the daemon names (from the app record) must be the one that served the app, else nothing runs
    should(message(await callTool(host, app?.sha256, 'refresh-time', { value: '2' }, 'other'))).containEql(
      'another MCP server',
    );
    const unnamed = await host.callFromApp({
      sha256: app?.sha256 ?? '',
      request: { method: 'tools/call', params: { name: 'refresh-time' } },
      signal: NEVER,
    });
    should(message(unnamed)).containEql('does not say which MCP server');
  });

  it('refuses an app served by two servers (its calls cannot be tied to one)', async () => {
    const { host } = await rig([stdio('a', { FIXTURE_PAGE: 'same' }), stdio('b', { FIXTURE_PAGE: 'same' })]);
    const one = await shownApp(host, 'a__get-time');
    const two = await shownApp(host, 'b__get-time');
    should(one?.sha256).equal(two?.sha256);
    should(message(await callTool(host, one?.sha256, 'refresh-time'))).containEql('more than one MCP server');
  });

  it('refuses an app that was never shown, and requests that are not exactly a hash and a tools/call or ui:// read', async () => {
    const { host } = await rig([stdio('apps')]);
    const unseen = '0'.repeat(64);
    should(message(await callTool(host, unseen, 'get-time'))).containEql('has not shown that app');
    const bad: unknown[] = [
      { sha256: 'abc', request: { method: 'tools/call', params: { name: 'get-time' } } },
      { sha256: unseen, request: { method: 'tools/call', params: { name: 'get-time' }, extra: true } },
      { sha256: unseen, request: { method: 'resources/read', params: { uri: 'https://x/y' } } },
      { sha256: unseen, request: { method: 'sampling/createMessage', params: {} } },
      { sha256: unseen, request: { method: 'tools/call', params: { name: 'get-time', arguments: 'x' } } },
    ];
    for (const input of bad)
      should(
        message(await host.callFromApp({ ...(input as { sha256: string; request: never }), signal: NEVER })),
      ).containEql('not a tools/call');
  });

  it('refuses a result over the cap (10 MB by default, 100 kB here), and cuts an app call off after the timeout', async () => {
    const { host } = await rig([stdio('apps', { FIXTURE_SLOW_MS: '3000', FIXTURE_HUGE_BYTES: '300000' })], {
      limits: { appCallTimeoutMs: 400, appCallMaxResultBytes: 100_000 },
    });
    const app = await shownApp(host);
    should(message(await callTool(host, app?.sha256, 'huge'))).containEql('more than 10 MB');
    should(message(await callTool(host, app?.sha256, 'slow'))).containEql('took longer than');
  });

  it('masks what the model and what an app are handed', async () => {
    const { host } = await rig([stdio('apps')]);
    should(await host.tools.call('apps__echo-secret', {}, NEVER)).eql({ ok: true, text: 'token=[secret]' });
    should(await host.tools.call('apps__failing', {}, NEVER)).eql({ ok: false, text: 'failed with [secret]' });
    const app = await shownApp(host);
    const answer = await callTool(host, app?.sha256, 'echo-secret');
    should(JSON.stringify(answer)).not.containEql(SECRET).and.containEql('[secret]');
  });

  it('shows no app for an oversize resource or a wrong MIME type, stores nothing, and still returns the tool text', async () => {
    const { host, home, notes } = await rig([stdio('apps')]);
    should(await host.tools.call('apps__big-app', {}, NEVER)).eql({ ok: true, text: 'big-result' });
    should(await host.tools.call('apps__bad-mime-app', {}, NEVER)).eql({ ok: true, text: 'bad-result' });
    should(notes.join('\n')).containEql('2 MiB').and.containEql('text/html;profile=mcp-app');
    should(await readdir(join(home, 'apps')).catch(() => [])).eql([]);
  });

  it('records an app that declares network as "wants network"; one entry it cannot read never leaves it strict', async () => {
    const { host } = await rig([stdio('apps')]);
    const outcome = await host.tools.call('apps__network-app', {}, NEVER);
    // the fixture declares 'https://evil.example; script-src *' beside clean domains: the whole declaration is "wants network"
    should(outcome.ok && outcome.app?.csp).eql({ connectDomains: ['*'] });
  });

  it('fetches and stores nothing when "show interactive apps" is off', async () => {
    const { host, home } = await rig([stdio('apps')], { showApps: false });
    should(await host.tools.call('apps__get-time', {}, NEVER)).eql({ ok: true, text: 'time-from-apps' });
    should(await readdir(join(home, 'apps')).catch(() => [])).eql([]);
  });

  it('keeps answering app calls for a stored app after the agent restarts (the origin record is on disk)', async () => {
    const first = await rig([stdio('apps')]);
    const app = await shownApp(first.host);
    await first.host.close();
    const second = await rig([stdio('apps'), stdio('other')], {}, first.home);
    should((await callTool(second.host, app?.sha256, 'refresh-time')).ok).be.true();
    const third = await rig([stdio('other')], {}, first.home);
    should(message(await callTool(third.host, app?.sha256, 'refresh-time'))).containEql('not connected');
  });

  it('a server that will not start is reported, not fatal, and SSE is refused in one sentence', async () => {
    const { host, notes } = await rig([
      stdio('apps'),
      { name: 'broken', command: join(tmpdir(), 'fyh-f-no-such-command'), args: [], env: [] },
      { name: 'legacy', type: 'sse', url: 'http://127.0.0.1:1/sse', headers: [] },
    ]);
    should(Object.fromEntries(host.servers.map(server => [server.name, server.connected]))).eql({
      apps: true,
      broken: false,
      legacy: false,
    });
    should(host.servers.find(server => server.name === 'legacy')?.problem).containEql('streamable HTTP');
    should(notes.length).equal(2);
    should(names(host)).containEql('apps__get-time');
  });
});

describe('connectMcp edges', () => {
  it('with no servers at all it answers an empty host: no tools, no servers, nothing to close', async () => {
    const { host, notes } = await rig([]);
    should(host.tools.list()).eql([]);
    should(host.servers).eql([]);
    should(host.list()).eql([]);
    should(notes).eql([]);
    should((await host.tools.call('anything__at-all', {}, NEVER)).ok).be.false();
  });

  it('picks up a tool the server adds later (tools/list_changed)', async () => {
    const { host } = await rig([stdio('apps')]);
    should(names(host)).not.containEql('apps__added');
    should((await host.tools.call('apps__add-tool', {}, NEVER)).ok).be.true();
    for (let attempt = 0; attempt < 100 && !names(host).includes('apps__added'); attempt += 1)
      await new Promise(resolve => setTimeout(resolve, 50));
    should(names(host)).containEql('apps__added');
  });

  it('says what a server that died at start wrote to stderr, and refuses a non-http address', async () => {
    const { host } = await rig([
      {
        name: 'dies',
        command: process.execPath,
        args: ['-e', 'console.error("boom-detail-line"); process.exit(1)'],
        env: [],
      },
      { name: 'ftp', type: 'http', url: 'ftp://127.0.0.1/mcp', headers: [] },
    ]);
    should(host.servers.find(server => server.name === 'dies')?.problem).containEql('boom-detail-line');
    should(host.servers.find(server => server.name === 'ftp')?.problem).containEql('http or https');
  });

  it('shows the same app twice and keeps one origin record', async () => {
    const { host, home } = await rig([stdio('apps')]);
    const first = await shownApp(host);
    const second = await shownApp(host);
    should(second).eql(first);
    const record = JSON.parse(await readFile(join(home, 'apps', `${first?.sha256}.json`), 'utf8')) as {
      origins: unknown[];
    };
    should(record.origins.length).equal(1);
  });

  it('cleans up its temporary file and reports the failure when an origin record cannot be written', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fyh-f-store-'));
    open.push({ home: dir });
    const store = fsAppStore(dir);
    const { sha256 } = await store.put(new TextEncoder().encode('<html>x</html>'));
    await mkdir(join(dir, 'apps', `${sha256}.json`));
    let failed = false;
    try {
      await store.addOrigin(sha256, { server: 'a', tool: 't', resourceUri: 'ui://a/x' });
    } catch {
      failed = true;
    }
    should(failed).be.true();
    should((await readdir(join(dir, 'apps'))).filter(name => name.endsWith('.tmp'))).eql([]);
  });
});

describe('connectMcp over streamable HTTP', () => {
  it('sends the headers it was given, lists tools and captures an app', async () => {
    const fixture = await startHttpFixture('web');
    let opened: Rig | undefined;
    try {
      opened = await rig([
        { name: 'web', type: 'http', url: fixture.url, headers: [{ name: 'Authorization', value: 'Bearer token-1' }] },
      ]);
      const { host, home } = opened;
      should(names(host)).containEql('web__get-time');
      const outcome = await host.tools.call('web__get-time', {}, NEVER);
      should(outcome.ok && outcome.app?.sha256).equal(sha(PAGE('web')));
      should((await stat(join(home, 'apps', `${sha(PAGE('web'))}.html`))).isFile()).be.true();
      should(fixture.authorizations.length).be.above(0);
      should(fixture.authorizations.every(header => header === 'Bearer token-1')).be.true();
    } finally {
      await opened?.host.close();
      await fixture.close();
    }
  });
});
