import { describe, it } from 'bun:test';
import should from 'should';
import type { AppCallRequest, McpContext } from '../../../contract/index.ts';
import type { AppStore } from '../../../agent/mcp/adapters/app-store.ts';
import type { RawTool, ServerConnection } from '../../../agent/mcp/adapters/connection.ts';
import { Host } from '../../../agent/mcp/host.ts';
import { limitsOf } from '../../../agent/mcp/lib/limits.ts';

const NEVER = new AbortController().signal;
const SHA = 'a'.repeat(64);

interface Fake extends ServerConnection {
  tools: RawTool[];
  calls: { tool: string; args: unknown }[];
  changed(): void;
  drop(): void;
}
const fake = (tools: RawTool[]): Fake => {
  let onChange = (): void => undefined;
  let onClose = (): void => undefined;
  const self: Fake = {
    tools,
    calls: [],
    listTools: async () => self.tools,
    callTool: async (tool, args) => {
      self.calls.push({ tool, args });
      return { content: [{ type: 'text', text: `ran ${tool}` }] };
    },
    readResource: async () => ({ contents: [] }),
    onToolsChanged: listener => {
      onChange = listener;
    },
    onClose: listener => {
      onClose = listener;
    },
    close: async () => undefined,
    changed: () => onChange(),
    drop: () => onClose(),
  };
  return self;
};
const tool = (name: string, meta?: unknown): RawTool => ({
  name,
  inputSchema: { type: 'object' },
  ...(meta === undefined ? {} : { _meta: meta }),
});
const store = (servers: string[]): AppStore => ({
  put: async html => ({ sha256: SHA, bytes: html.byteLength }),
  has: async sha => sha === SHA,
  origins: async sha => (sha === SHA ? servers.map(server => ({ server, tool: 't', resourceUri: 'ui://x' })) : []),
  addOrigin: async () => undefined,
});
const context = (mask: (text: string) => string = text => text): McpContext => ({
  home: '/unused',
  signal: NEVER,
  mask,
  note: () => undefined,
  client: { name: 'test', version: '0' },
});
async function host(
  connections: Record<string, Fake>,
  servers = Object.keys(connections),
  ctx = context(),
): Promise<Host> {
  const h = new Host(
    Object.entries(connections).map(([name, connection]) => ({ name, connection, digest: `digest-of-${name}` })),
    ctx,
    { limits: limitsOf(undefined), showApps: true },
    store(servers),
  );
  await h.start(NEVER);
  return h;
}
const call = (name: string, args?: Record<string, unknown>): AppCallRequest => ({
  method: 'tools/call',
  params: { name, ...(args === undefined ? {} : { arguments: args }) },
});
const ask = async (h: Host, request: AppCallRequest, server: string | null = 's', sha256 = SHA) =>
  h.callFromApp({ sha256, ...(server === null ? {} : { server }), request, signal: NEVER });
const why = (answer: { ok: boolean } & Record<string, unknown>): string => String(answer.message ?? '');

describe('Host tool table', () => {
  it('hides every tool whose visibility lacks "model", including a malformed one, but still lists them all', async () => {
    const h = await host({
      s: fake([
        tool('open'),
        tool('app-only', { ui: { visibility: ['app'] } }),
        tool('broken', { ui: { visibility: 'app' } }),
        tool('both', { ui: { visibility: ['model', 'app'] } }),
      ]),
    });
    should(h.tools.list().map(spec => spec.name)).eql(['s__open', 's__both']);
    should(await h.tools.call('s__app-only', {}, NEVER)).eql({
      ok: false,
      text: 'There is no MCP tool named s__app-only.',
    });
    should(h.list().map(info => [info.tool, info.visibility])).eql([
      ['open', ['model', 'app']],
      ['app-only', ['app']],
      ['broken', []],
      ['both', ['model', 'app']],
    ]);
  });

  it('asks for a tool unless its server says that it only reads', async () => {
    const saying = (name: string, annotations: unknown): RawTool => ({ ...tool(name), annotations });
    const h = await host({
      s: fake([
        saying('reads', { readOnlyHint: true }),
        saying('writes', { readOnlyHint: false }),
        saying('odd', { readOnlyHint: 'true' }),
        saying('none', null),
        tool('silent'),
      ]),
    });
    should(h.tools.list().map(spec => [spec.name, spec.asks])).eql([
      ['s__reads', undefined],
      ['s__writes', true],
      ['s__odd', true],
      ['s__none', true],
      ['s__silent', true],
    ]);
  });

  it('gives colliding sanitised names distinct model names and routes each to its own tool', async () => {
    const s = fake([tool('a b'), tool('a_b')]);
    const h = await host({ s });
    const listed = h.tools.list().map(spec => spec.name);
    should(new Set(listed).size).equal(2);
    await h.tools.call(listed[0] ?? '', {}, NEVER);
    await h.tools.call(listed[1] ?? '', {}, NEVER);
    should(s.calls.map(c => c.tool)).eql(['a b', 'a_b']);
  });

  it('re-reads the tools when the server says they changed, and drops them when it stops', async () => {
    const s = fake([tool('one')]);
    const h = await host({ s });
    s.tools = [tool('one'), tool('two')];
    s.changed();
    await Bun.sleep(20);
    should(h.tools.list().map(spec => spec.name)).eql(['s__one', 's__two']);
    s.drop();
    should(h.tools.list()).eql([]);
    should(h.servers).eql([{ name: 's', connected: false, problem: 'the server stopped' }]);
    should((await h.tools.call('s__one', {}, NEVER)).ok).be.false();
  });

  it('refuses arguments that are not an object', async () => {
    const h = await host({ s: fake([tool('one')]) });
    for (const bad of [[], 'x', 3, null]) should((await h.tools.call('s__one', bad, NEVER)).ok).be.false();
    should((await h.tools.call('s__one', undefined, NEVER)).ok).be.true();
  });
});

describe('Host callFromApp', () => {
  it('resolves the tool only in the app\'s own server, and only when its visibility includes "app"', async () => {
    const s = fake([
      tool('refresh', { ui: { visibility: ['app'] } }),
      tool('model', { ui: { visibility: ['model'] } }),
      tool('bad', { ui: { visibility: 'app' } }),
      tool('open'),
    ]);
    const o = fake([tool('refresh', { ui: { visibility: ['app'] } })]);
    const h = await host({ s, o }, ['s']);
    should((await ask(h, call('refresh'))).ok).be.true();
    should(s.calls.length).equal(1);
    should(o.calls.length).equal(0);
    should(why(await ask(h, call('model')))).containEql('not offered to apps');
    should(why(await ask(h, call('bad')))).containEql('not offered to apps');
    should((await ask(h, call('open'))).ok).be.true();
    should(o.calls.length).equal(0);
  });

  it('requires the call to name the server the app was served by, and refuses any other or none', async () => {
    const s = fake([tool('refresh')]);
    const o = fake([tool('refresh')]);
    const h = await host({ s, o }, ['s']);
    should((await ask(h, call('refresh'), 's')).ok).be.true();
    should(why(await ask(h, call('refresh'), 'o'))).containEql('another MCP server');
    should(why(await ask(h, call('refresh'), ''))).containEql('another MCP server');
    should(why(await ask(h, call('refresh'), null))).containEql('does not say which MCP server');
    should(s.calls.length).equal(1);
    should(o.calls.length).equal(0);
  });

  it('does not call a server that has stopped or is not connected', async () => {
    const s = fake([tool('refresh', { ui: { visibility: ['app'] } })]);
    const h = await host({ s });
    s.drop();
    should(why(await ask(h, call('refresh')))).containEql('not running');
    should(s.calls).eql([]);
    const gone = await host({ s: fake([tool('refresh')]) }, ['elsewhere']);
    should(why(await ask(gone, call('refresh'), 'elsewhere'))).containEql('not connected');
  });

  it('names a server failure in one masked sentence', async () => {
    const s = fake([tool('refresh')]);
    s.callTool = async () => {
      throw new Error('boom token=abc');
    };
    const h = await host(
      { s },
      ['s'],
      context(text => text.replace('abc', '[m]')),
    );
    should(await ask(h, call('refresh'))).eql({ ok: false, message: 'boom token=[m]' });
  });
});

describe('Host app capture', () => {
  const PAGE = '<!doctype html><p>app</p>';
  const served = (): Fake => {
    const s = fake([tool('show', { ui: { resourceUri: 'ui://s/show' } })]);
    s.readResource = async () => ({
      contents: [{ uri: 'ui://s/show', mimeType: 'text/html;profile=mcp-app', text: PAGE }],
    });
    return s;
  };

  it("puts the digest of the serving server's config on the AppRef, and on no other field", async () => {
    const h = await host({ s: served(), t: served() });
    const shown = await h.tools.call('s__show', {}, NEVER);
    should(shown.ok && shown.app?.serverDigest).equal('digest-of-s');
    const other = await h.tools.call('t__show', {}, NEVER);
    should(other.ok && other.app?.serverDigest).equal('digest-of-t');
  });
});
