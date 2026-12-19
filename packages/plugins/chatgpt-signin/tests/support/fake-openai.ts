import { ISSUER } from '../../contract/index.ts';
import { base64Url } from '../../daemon/lib/pkce.ts';
import type { Http, HttpRequest, HttpResponse } from '../../daemon/lib/ports.ts';
import type { Keys } from './world.ts';

interface Code {
  readonly challenge: string;
  readonly redirect: string;
  readonly clientId: string;
  readonly nonce: string;
  readonly sub: string;
}

/**
 * A local fake of OpenAI's auth server and Responses endpoint, on a real socket. It enforces what the real one does that
 * matters here: PKCE (S256) and the same redirect URI at the exchange, single-use codes, single-use ROTATING refresh
 * tokens (a reused one is `refresh_token_reused`), the resource parameter, and a Bearer check at /v1/responses.
 */
export class FakeOpenAI {
  readonly server: ReturnType<typeof Bun.serve>;
  readonly issued = new Map<string, Code>();
  readonly refreshTokens = new Map<string, { clientId: string; sub: string; live: boolean }>();
  readonly accessTokens = new Set<string>();
  readonly revoked: string[] = [];
  readonly log: string[] = [];
  expiresIn = 3600;
  nowMs = Date.now();
  private counter = 0;

  constructor(private readonly keys: Keys) {
    this.server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: request => this.handle(request) });
  }

  get origin(): string {
    return `http://127.0.0.1:${this.server.port}`;
  }

  stop(): void {
    this.server.stop(true);
  }

  /** What the real authorize page does after the person approves: bind a code to the request and build the failed-page address. */
  approve(authorizeUrl: string, over: { readonly sub?: string; readonly dropClientId?: boolean } = {}): string {
    const query = new URL(authorizeUrl).searchParams;
    const requested = query.get('client_id') as string;
    this.counter += 1;
    const clientId = requested === 'dynamic_agent_client' ? `oaiapp_fake${this.counter}` : requested;
    this.counter += 1;
    const code = `code-${this.counter}`;
    this.issued.set(code, {
      challenge: query.get('code_challenge') as string,
      redirect: query.get('redirect_uri') as string,
      clientId,
      nonce: query.get('nonce') as string,
      sub: over.sub ?? 'user-1',
    });
    const back = new URLSearchParams({ code, state: query.get('state') as string, scope: 'x' });
    if (over.dropClientId !== true) back.set('client_id', clientId);
    return `${query.get('redirect_uri')}?${back.toString()}`;
  }

  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    this.log.push(`${request.method} ${url.pathname}`);
    if (url.pathname === '/.well-known/jwks.json') return Response.json({ keys: [this.keys.jwk] });
    if (url.pathname === '/.well-known/openid-configuration')
      return Response.json({ issuer: ISSUER, revocation_endpoint: `${ISSUER}/api/accounts/oauth/revoke` });
    if (url.pathname === '/api/accounts/oauth/revoke') {
      const body = new URLSearchParams(await request.text());
      this.revoked.push(body.get('token') as string);
      const entry = this.refreshTokens.get(body.get('token') as string);
      if (entry !== undefined) entry.live = false;
      return new Response('', { status: 200 });
    }
    if (url.pathname === '/api/accounts/oauth/token')
      return await this.token(new URLSearchParams(await request.text()));
    if (url.pathname === '/v1/responses') {
      const bearer = request.headers.get('authorization')?.replace(/^Bearer /u, '') ?? '';
      if (!this.accessTokens.has(bearer)) return Response.json({ detail: 'unauthorized' }, { status: 401 });
      const body = (await request.json()) as { store?: unknown; stream?: unknown };
      if (body.store !== false || body.stream !== true)
        return Response.json(
          { error: { code: 'subscription_sharing_unsupported_capability', param: 'store' } },
          { status: 400 },
        );
      return new Response('event: response.completed\ndata: {"type":"response.completed"}\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    return new Response('{}', { status: 404 });
  }

  private async token(form: URLSearchParams): Promise<Response> {
    const bad = (code: string, status = 400): Response => Response.json({ error: code }, { status });
    if (form.get('resource') !== 'https://api.openai.com/v1') return bad('invalid_target');
    const grant = form.get('grant_type');
    if (grant === 'authorization_code') {
      const code = this.issued.get(form.get('code') ?? '');
      if (code === undefined) return bad('invalid_grant');
      this.issued.delete(form.get('code') as string);
      const verifier = form.get('code_verifier') ?? '';
      const digest = base64Url(
        new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
      );
      if (
        digest !== code.challenge ||
        form.get('redirect_uri') !== code.redirect ||
        form.get('client_id') !== code.clientId
      )
        return bad('invalid_grant');
      return Response.json(await this.mint(code.clientId, code.sub, code.nonce));
    }
    if (grant === 'refresh_token') {
      const entry = this.refreshTokens.get(form.get('refresh_token') ?? '');
      if (entry === undefined) return bad('invalid_grant');
      if (!entry.live) return bad('refresh_token_reused');
      if (entry.clientId !== form.get('client_id')) return bad('invalid_client', 401);
      entry.live = false;
      return Response.json(await this.mint(entry.clientId, entry.sub, undefined));
    }
    return bad('unsupported_grant_type');
  }

  private async mint(clientId: string, sub: string, nonce: string | undefined): Promise<unknown> {
    this.counter += 1;
    const access = `fake-access-${this.counter}`;
    const refresh = `fake-refresh-${this.counter}`;
    this.accessTokens.add(access);
    this.refreshTokens.set(refresh, { clientId, sub, live: true });
    const body: Record<string, unknown> = {
      access_token: access,
      refresh_token: refresh,
      token_type: 'Bearer',
      expires_in: this.expiresIn,
      scope: 'chatgpt.tokens.use.direct email offline_access openid profile resource.invoke',
    };
    if (nonce !== undefined)
      body.id_token = await this.keys.sign({
        iss: ISSUER,
        aud: clientId,
        exp: Math.floor(this.nowMs / 1000) + 3600,
        nonce,
        sub,
        email: 'person@example.com',
      });
    return body;
  }
}

/** The real network to the fake: `https://auth.openai.com` and `https://api.openai.com` are rewritten to the local socket. */
export class RewritingHttp implements Http {
  constructor(private readonly origin: string) {}
  async request(request: HttpRequest): Promise<HttpResponse> {
    const url = request.url.replace(/^https:\/\/(?:auth|api)\.openai\.com/u, this.origin);
    const response = await fetch(url, {
      method: request.method,
      headers: request.headers ?? {},
      ...(request.body === undefined ? {} : { body: request.body }),
      redirect: 'manual',
    });
    return { status: response.status, text: await response.text() };
  }
}
