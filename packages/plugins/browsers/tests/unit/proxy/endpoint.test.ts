import { describe, it } from 'bun:test';
import { BrowserProxySettingSchema, PROXY_SECRET_NAMES } from '../../../contract/index.ts';
import should from 'should';
import { BrowserControlError } from '../../../daemon/worker/control/policy.ts';
import {
  browserProxyStatus,
  type ProxySecretReader,
  type ProxySecretRefusal,
  proxyEndpoint,
  readProxySecrets,
  resolveBrowserProxy,
} from '../../../daemon/proxy/endpoint.ts';

const setting = (extra: Record<string, unknown> = {}) =>
  BrowserProxySettingSchema.parse({ url: 'http://proxy.example:8080', ...extra });

describe('proxy endpoint', () => {
  it('should read the scheme, host and port the setting names', () => {
    // Act + Assert
    should(proxyEndpoint('http://proxy.example:8080')).eql({ scheme: 'http', host: 'proxy.example', port: 8080 });
    should(proxyEndpoint('socks5://[::1]:1081')).eql({ scheme: 'socks5', host: '::1', port: 1081 });
  });

  it("should use the scheme's own port when the address has none", () => {
    // Act + Assert
    should(proxyEndpoint('http://p.example').port).equal(80);
    should(proxyEndpoint('https://p.example').port).equal(443);
    should(proxyEndpoint('socks5://p.example').port).equal(1080);
  });
});

describe('browser proxy status', () => {
  it('should show the address, whether it signs in and how many hosts skip it, and nothing secret', () => {
    // Arrange
    const proxy = setting({
      bypass: ['*.internal.example', '10.0.0.0/8'],
      username: '${secret:PROXY_USER}',
      password: '${secret:PROXY_PASSWORD}',
    });

    // Act
    const status = browserProxyStatus(proxy);

    // Assert
    should(status).eql({ url: 'http://proxy.example:8080', authenticated: true, bypassCount: 2 });
    should(JSON.stringify(status)).not.containEql('PROXY_');
  });

  it('should say a proxy without credentials does not sign in', () => {
    // Act + Assert
    should(browserProxyStatus(setting()).authenticated).be.false();
  });
});

describe('resolving a browser proxy', () => {
  const credentials = {
    username: '${secret:PROXY_USER}',
    password: '${secret:PROXY_PASSWORD}',
  };

  it('should need no secrets for a proxy that does not sign in', () => {
    // Act
    const resolved = resolveBrowserProxy(setting(), new Map());

    // Assert
    should(resolved.credentials).be.undefined();
  });

  it('should put the secrets the references name behind the credentials', () => {
    // Act
    const resolved = resolveBrowserProxy(
      setting(credentials),
      new Map([
        ['PROXY_USER', 'alice'],
        ['PROXY_PASSWORD', 's3cret'],
      ]),
    );

    // Assert
    should(resolved.credentials).eql({ username: 'alice', password: 's3cret' });
  });

  it('should refuse the launch, naming the missing secret and the fix, when the store lacks one', () => {
    // Act
    const act = () => resolveBrowserProxy(setting(credentials), new Map([['PROXY_USER', 'alice']]));

    // Assert
    should(act).throw(BrowserControlError, { code: 'launch_failed' });
    should(act).throw(/PROXY_PASSWORD/u);
    should(act).throw(/fy secret set PROXY_PASSWORD/u);
  });

  it('should name every missing secret', () => {
    // Act
    const act = () => resolveBrowserProxy(setting(credentials), new Map());

    // Assert
    should(act).throw(/PROXY_USER, PROXY_PASSWORD/u);
  });
});

describe('reading the secrets a browser proxy names', () => {
  const signedIn = setting({ username: '${secret:PROXY_USER}', password: '${secret:PROXY_PASSWORD}' });
  const held: Readonly<Record<string, string>> = { PROXY_USER: 'alice', PROXY_PASSWORD: 's3cret-value' };
  const reading =
    (refusals: Readonly<Record<string, ProxySecretRefusal>> = {}): ProxySecretReader =>
    async name => {
      const refused = refusals[name];
      if (refused !== undefined) return { refused };
      return { reveal: () => held[name] ?? '' };
    };

  it('should read both secrets, so the launch can answer the proxy', async () => {
    // Act
    const values = await readProxySecrets(signedIn, reading(), PROXY_SECRET_NAMES);

    // Assert
    should(resolveBrowserProxy(signedIn, values).credentials).eql({ username: 'alice', password: 's3cret-value' });
  });

  it('should read nothing for a proxy that does not sign in', async () => {
    // Act
    const values = await readProxySecrets(setting(), reading({ PROXY_USER: 'unknown' }), PROXY_SECRET_NAMES);

    // Assert
    should(values.size).equal(0);
  });

  it('should leave out a secret the store does not hold, so the launch refuses naming it and `fy secret set`', async () => {
    // Act
    const values = await readProxySecrets(signedIn, reading({ PROXY_PASSWORD: 'unknown' }), PROXY_SECRET_NAMES);

    // Assert
    should(values.has('PROXY_PASSWORD')).be.false();
    should(() => resolveBrowserProxy(signedIn, values)).throw(/fy secret set PROXY_PASSWORD/u);
  });

  it('should refuse a name Browsers may not read, naming it and the allowed names, never a value', async () => {
    // Act
    const act = readProxySecrets(signedIn, reading({ PROXY_USER: 'not_declared' }), PROXY_SECRET_NAMES);

    // Assert
    const error = await act.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    should(error).be.instanceOf(BrowserControlError);
    const message = (error as Error).message;
    should(message).containEql('PROXY_USER');
    should(message).containEql('PROXY_USER and PROXY_PASSWORD');
    should(message).not.containEql('s3cret-value');
    should(message).not.containEql('alice');
  });

  it('should refuse a name outside the proxy allowlist BEFORE the resolver runs, so no other Browsers secret can reach the proxy', async () => {
    // Arrange
    const other = setting({ username: '${secret:CAPSOLVER_API_KEY}', password: '${secret:PROXY_PASSWORD}' });
    const asked: string[] = [];
    const spy: ProxySecretReader = async name => {
      asked.push(name);
      return { reveal: () => 'capsolver-key-value' };
    };

    // Act
    const error = await readProxySecrets(other, spy, PROXY_SECRET_NAMES).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    // Assert
    should(asked).eql([]);
    should(error).be.instanceOf(BrowserControlError);
    should((error as Error).message).containEql('CAPSOLVER_API_KEY');
    should((error as Error).message).containEql('PROXY_USER and PROXY_PASSWORD');
    should((error as Error).message).not.containEql('capsolver-key-value');
  });

  it('should refuse a secret the saved settings do not name yet, saying to save the proxy first', async () => {
    // Act
    const act = readProxySecrets(signedIn, reading({ PROXY_PASSWORD: 'not_configured' }), PROXY_SECRET_NAMES);

    // Assert
    await act.then(
      () => should.fail(undefined, undefined, 'it should have refused'),
      (caught: unknown) => {
        should(caught).be.instanceOf(BrowserControlError);
        should((caught as Error).message).match(/PROXY_PASSWORD.*Save the proxy/u);
      },
    );
  });
});
