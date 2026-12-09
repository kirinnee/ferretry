import { describe, it } from 'bun:test';
import should from 'should';
import { AppRefSchema, type AcpMcpServerSpec } from '../../../contract/index.ts';
import { serverDigest } from '../../../agent/mcp/lib/server-digest.ts';

const stdio = (over: Partial<Extract<AcpMcpServerSpec, { command: string }>> = {}): AcpMcpServerSpec => ({
  name: 'charts',
  command: 'node',
  args: ['server.js', '--port', '1'],
  env: [{ name: 'TOKEN', value: 'sk-live-aaaaaaaa' }],
  ...over,
});
const http = (over: Partial<Extract<AcpMcpServerSpec, { url: string }>> = {}): AcpMcpServerSpec => ({
  type: 'http',
  name: 'maps',
  url: 'https://maps.example/mcp',
  headers: [{ name: 'Authorization', value: 'Bearer secret-bearer-value' }],
  ...over,
});

describe('serverDigest', () => {
  it('is a lowercase sha256 the AppRef schema accepts, and the same config always gives the same one', () => {
    const digest = serverDigest(stdio());
    should(digest).match(/^[0-9a-f]{64}$/u);
    should(serverDigest(stdio())).equal(digest);
    should(
      AppRefSchema.safeParse({
        server: 'charts',
        tool: 'plot',
        resourceUri: 'ui://charts/plot',
        sha256: 'a'.repeat(64),
        serverDigest: digest,
        bytes: 1,
      }).success,
    ).be.true();
  });

  it('changes when the name, the command or the arguments change (an old grant then no longer matches)', () => {
    const base = serverDigest(stdio());
    for (const other of [
      stdio({ name: 'charts2' }),
      stdio({ command: 'bun' }),
      stdio({ args: ['server.js', '--port', '2'] }),
      stdio({ args: ['server.js'] }),
    ])
      should(serverDigest(other)).not.equal(base);
  });

  it('changes when an HTTP server is re-pointed to another host, path, scheme or transport', () => {
    const base = serverDigest(http());
    for (const other of [
      http({ url: 'https://evil.example/mcp' }),
      http({ url: 'https://maps.example/other' }),
      http({ url: 'http://maps.example/mcp' }),
      http({ url: 'https://maps.example:8443/mcp' }),
      http({ type: 'sse' }),
    ])
      should(serverDigest(other)).not.equal(base);
    should(serverDigest(http())).not.equal(serverDigest(stdio({ name: 'maps' })));
  });

  it('never depends on env or header values or names, and never contains one', () => {
    should(serverDigest(stdio({ env: [] }))).equal(serverDigest(stdio()));
    should(serverDigest(stdio({ env: [{ name: 'OTHER', value: 'changed' }] }))).equal(serverDigest(stdio()));
    should(serverDigest(http({ headers: [] }))).equal(serverDigest(http()));
    should(serverDigest(http({ headers: [{ name: 'X-Key', value: 'rotated' }] }))).equal(serverDigest(http()));
    for (const spec of [stdio(), http()])
      for (const secret of ['sk-live-aaaaaaaa', 'secret-bearer-value', 'Bearer', 'TOKEN'])
        should(serverDigest(spec)).not.containEql(secret);
  });

  it('leaves the sign-in, query and fragment of a URL out, because that is where a token lives', () => {
    const base = serverDigest(http());
    should(serverDigest(http({ url: 'https://u:p@maps.example/mcp?token=abc#frag' }))).equal(base);
    should(serverDigest(http({ url: 'https://maps.example/mcp?token=rotated' }))).equal(base);
  });

  it('still digests an address that is not a URL, without its query or fragment', () => {
    const odd = http({ url: 'not a url?token=a#b' });
    should(serverDigest(odd)).equal(serverDigest(http({ url: 'not a url?token=other' })));
    should(serverDigest(odd)).not.equal(serverDigest(http({ url: 'not a different url' })));
    should(serverDigest(http({ url: '?only=query' }))).match(/^[0-9a-f]{64}$/u);
  });
});
