import { expect } from 'bun:test';
import { type OAuthClientProvider, UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { RealDaemon } from './daemon.ts';
import { systemPickedPort } from './system-picked-port.ts';

/**
 * THE OFFICIAL MCP CLIENT, SIGNED IN TO A REAL DAEMON: the connector is switched on at an address of its own, the client registers itself, the
 * owner approves the match code at the machine, and the client holds a real grant. Loopback only, and a port-less callback address.
 */
const CALLBACK = 'http://127.0.0.1/cb';
/**
 * The connector's address is written into its config (the issuer names the port) before it listens, so the port cannot be
 * 0 and read back, and a port proved free beforehand can be taken again before the daemon binds. So the test asks the system
 * for a free port, keeps the first one the DAEMON itself bound (the connector answers its own 400 there and says it is on),
 * and asks again when a port was taken in between. A held port is skipped, never trusted.
 */
const ATTEMPTS = 8;
const originOf = (port: number): string => `http://127.0.0.1:${String(port)}`;
const configFor = (port: number): string =>
  `enabled: true\npublicUrl: ${originOf(port)}\nport: ${String(port)}\nextraRedirectUris:\n  - ${CALLBACK}\n`;

/** Switches the connector on as the owner; answers the address it listens at. */
export async function listeningAt(daemon: RealDaemon): Promise<string> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const candidate = await systemPickedPort();
    const put = await daemon.call('PUT', '/v1/config/file', { path: 'connector.yaml', text: configFor(candidate) });
    expect(put.status, put.text).toBe(200);
    // A held port never answers the connector's 400, so a skipped candidate costs only these cheap fetches.
    for (let wait = 0; wait < 30; wait++) {
      const answered =
        (await fetch(`${originOf(candidate)}/oauth/authorize/wait`).catch(() => undefined))?.status === 400;
      if (answered && ((await daemon.fy(['mcp-server', '--json'])).json as { enabled: boolean }).enabled)
        return originOf(candidate);
      await Bun.sleep(100);
    }
  }
  throw new Error('the connector listened on none of the ports the system offered');
}

/** The SDK's OAuth seam, in memory: what a real MCP client keeps between its sign-in's two halves. */
class Provider implements OAuthClientProvider {
  authorization: URL | undefined;
  private info: OAuthClientInformationMixed | undefined;
  private saved: OAuthTokens | undefined;
  private verifier = '';
  readonly redirectUrl = CALLBACK;
  readonly clientMetadata: OAuthClientMetadata = {
    client_name: 'E2E MCP client',
    redirect_uris: [CALLBACK],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: 'fleet:read fleet:write',
  };
  clientInformation() {
    return this.info;
  }
  saveClientInformation(info: OAuthClientInformationMixed) {
    this.info = info;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(tokens: OAuthTokens) {
    this.saved = tokens;
  }
  redirectToAuthorization(url: URL) {
    this.authorization = url;
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    return this.verifier;
  }
}

export interface SignedIn {
  readonly client: Client;
  readonly tokens: () => OAuthTokens | undefined;
  /** One tool call, as text. */
  call(name: string, args?: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}

const asText = (result: unknown): string =>
  ((result as { content?: { text: string }[] }).content ?? []).map(part => part.text).join('\n');

/** Registers, is approved by the owner at the machine, and connects. */
export async function signIn(daemon: RealDaemon, origin: string): Promise<SignedIn> {
  const provider = new Provider();
  const transportFor = () => new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { authProvider: provider });
  // First contact has no token: the SDK registers itself, builds the authorization URL and stops at the owner.
  const first = new Client({ name: 'e2e', version: '1' });
  const transport = transportFor();
  await expect(first.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);
  const authorization = provider.authorization;
  expect(authorization?.origin).toBe(origin);
  const redirected = await fetch(authorization as URL, { redirect: 'manual' });
  expect(redirected.status).toBe(302);
  const waitUrl = redirected.headers.get('location') ?? '';
  const html = await (await fetch(waitUrl)).text();
  const code = /<strong class="code">([A-Z0-9]{3}-[A-Z0-9]{3})<\/strong>/u.exec(html)?.[1] ?? '';
  expect(code).not.toBe('');
  const approved = await daemon.fy(['mcp-server', 'approve', code]);
  expect(approved.code, approved.err).toBe(0);
  const callback = new URL((await fetch(waitUrl, { redirect: 'manual' })).headers.get('location') ?? '');
  await transport.finishAuth(callback.searchParams.get('code') ?? '');
  expect(provider.tokens()?.access_token).toStartWith('fyc_at_');

  const client = new Client({ name: 'e2e', version: '1' });
  await client.connect(transportFor());
  return {
    client,
    tokens: () => provider.tokens(),
    call: async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args });
      return { text: asText(result), isError: result.isError === true };
    },
  };
}
