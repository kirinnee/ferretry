/**
 * A credentialed browser proxy launches (docs/browser-proxy.md › Credentials): the sign-in's `${secret:NAME}` references are read through
 * the kernel's own-secret resolve under the REAL manifest's permissions and config, then answer a fake proxy that demands
 * a sign-in. Nothing here reaches a network: the proxy is a loopback socket.
 */
import { afterEach, describe, it } from 'bun:test';
import { connect, createServer, type Server } from 'node:net';
import should from 'should';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { BrowserProxySettingSchema, PROXY_SECRET_NAMES } from '../../../contract/index.ts';
import { proxyEndpoint, readProxySecrets, resolveBrowserProxy } from '../../../daemon/proxy/endpoint.ts';
import { ProxySignInRelay } from '../../../daemon/proxy/adapters/sign-in-relay.ts';
import manifest from '../../../manifest.ts';
import { noHolder } from '../../support/listener-prover.ts';

const AUTH = `Proxy-Authorization: Basic ${Buffer.from('alice:s3cret-value').toString('base64')}`;
const servers: Server[] = [];
const relays: ProxySignInRelay[] = [];

/** An HTTP proxy that wants `alice:s3cret-value` and says so with a 407 otherwise. */
async function demandingProxy(): Promise<number> {
  const server = createServer(client =>
    client.once('data', data => {
      const text = data.toString();
      client.end(
        text.includes(AUTH)
          ? 'HTTP/1.1 200 Connection Established\r\n\r\n'
          : 'HTTP/1.1 407 Proxy Authentication Required\r\n\r\n',
      );
    }),
  );
  servers.push(server);
  return await new Promise(resolve =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)),
  );
}

/** The real Browsers permissions and config, with a stand-in daemon half that only hands out `kernel.secrets`. */
async function browsersHost(vault: Record<string, string>, config: Record<string, unknown>) {
  let secrets: Parameters<typeof readProxySecrets>[1] | undefined;
  const plugin = implementDaemon(
    definePlugin({
      id: manifest.id,
      title: manifest.title,
      version: manifest.version,
      api: manifest.api,
      core: false,
      kinds: [],
      permissions: { secrets: manifest.permissions?.secrets ?? [] },
      data: { config: manifest.data.config },
    }),
    {
      build: ({ kernel }) => {
        secrets = async name => {
          const found = await kernel.secrets.resolve(name);
          return 'refused' in found ? found : { reveal: () => found.reveal() };
        };
        return {};
      },
    },
  );
  const host = await testHost({ plugins: [plugin], config: { 'browsers.yaml': config }, vault });
  if (secrets === undefined) throw new Error('the half was not built');
  return { host, read: secrets };
}

async function through(relayPort: number): Promise<string> {
  return await new Promise(resolve => {
    const socket = connect(relayPort, '127.0.0.1', () =>
      socket.write('CONNECT example.test:443 HTTP/1.1\r\nHost: example.test:443\r\n\r\n'),
    );
    let received = '';
    socket.on('data', data => (received += data));
    socket.on('close', () => resolve(received));
  });
}

afterEach(async () => {
  await Promise.all(relays.splice(0).map(relay => relay.close()));
  for (const server of servers.splice(0)) server.close();
});

describe('a credentialed browser proxy', () => {
  it('should launch through a proxy that demands a sign-in, with the secrets read from the store', async () => {
    // Arrange
    const proxyPort = await demandingProxy();
    const url = `http://127.0.0.1:${proxyPort}`;
    const config = {
      mode: 'headless',
      proxy: { url, username: '${secret:PROXY_USER}', password: '${secret:PROXY_PASSWORD}' },
    };
    const { host, read } = await browsersHost({ PROXY_USER: 'alice', PROXY_PASSWORD: 's3cret-value' }, config);
    const setting = BrowserProxySettingSchema.parse(config.proxy);

    // Act
    const resolved = resolveBrowserProxy(setting, await readProxySecrets(setting, read, PROXY_SECRET_NAMES));
    if (resolved.credentials === undefined) throw new Error('the proxy signs in, so credentials were expected');
    const relay = await ProxySignInRelay.start(proxyEndpoint(url), resolved.credentials, undefined, {
      holder: noHolder,
    });
    relays.push(relay);
    const reply = await through(relay.port);

    // Assert
    should(reply).startWith('HTTP/1.1 200');
    await host.stop();
  });

  it('should refuse naming the secret, and never a value, when the store does not hold one', async () => {
    // Arrange
    const config = {
      mode: 'headless',
      proxy: { url: 'http://127.0.0.1:1', username: '${secret:PROXY_USER}', password: '${secret:PROXY_PASSWORD}' },
    };
    const { host, read } = await browsersHost({ PROXY_USER: 'alice' }, config);
    const setting = BrowserProxySettingSchema.parse(config.proxy);

    // Act
    const act = async () => resolveBrowserProxy(setting, await readProxySecrets(setting, read, PROXY_SECRET_NAMES));

    // Assert
    await act().then(
      () => should.fail(undefined, undefined, 'the launch should have refused'),
      (error: Error) => {
        should(error.message).containEql('PROXY_PASSWORD');
        should(error.message).containEql('fy secret set PROXY_PASSWORD');
        should(error.message).not.containEql('alice');
      },
    );
    await host.stop();
  });
});
