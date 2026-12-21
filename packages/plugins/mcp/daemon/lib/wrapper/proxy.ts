import {
  MCP_WRAPPER_RENEW_SHARE,
  mcpWrapperCredentialOf,
  type McpWrapperRenewReason,
} from '../../../contract/wrapper.ts';
import { credentialDigest } from './digest.ts';

/** The clock the proxy reads: epoch milliseconds, and one timer that can be cancelled. */
export interface WrapperClock {
  nowMs(): number;
  after(delayMs: number, fn: () => void): () => void;
}

export interface WrapperProxyDeps {
  /** The server's own address: every call goes here, whatever path the ferret used after its credential. */
  readonly upstream: string;
  /** Sends one request to the server. A fetch that never follows a redirect (the token must not follow one). */
  readonly send: (request: Request) => Promise<Response>;
  readonly clock: WrapperClock;
  /** Asks the daemon for a fresh token. The answer arrives as a later {@link WrapperProxy.setToken} or {@link WrapperProxy.unavailable}. */
  readonly ask: (reason: McpWrapperRenewReason) => void;
}

/** The most a ferret may send in one call. A tool call is JSON; this only bounds a hostile or broken sender. */
export const WRAPPER_MAX_BODY_BYTES = 8 * 1024 * 1024;
/** How long the server gets to start answering (its headers); the stream after that is the call's own length. */
export const WRAPPER_UPSTREAM_TIMEOUT_MS = 60_000;
/** How long a call waits for the daemon's answer to a renewal it asked for. */
export const WRAPPER_RENEW_WAIT_MS = 10_000;
/** The soonest a token is asked for again, so a provider that hands the same expiry back is not asked in a loop. */
export const WRAPPER_MIN_AHEAD_MS = 30_000;

/** The request headers that cross to the server: what MCP's streamable HTTP transport uses, and nothing a ferret could use to carry its own credential. */
const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'content-type',
  'mcp-session-id',
  'mcp-protocol-version',
  'last-event-id',
  'user-agent',
] as const;

/** The response headers that do NOT cross back: framing the proxy recomputes, and the server's own sign-in challenge. */
const DROPPED_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-encoding',
  'content-length',
  'set-cookie',
  'www-authenticate',
]);

const SIGN_IN_AGAIN =
  'The MCP server did not accept Ferretry’s sign-in. Sign in to it again in Ferretry, then reconnect this server.';

const sentence = (status: number, text: string): Response =>
  new Response(JSON.stringify({ error: text }), { status, headers: { 'content-type': 'application/json' } });

/**
 * "SIGN IN AGAIN" is answered 503 with a JSON-RPC error, NEVER 401. Measured with the real `claude` CLI (docs/mcp-oauth.md › The
 * sign-in-again answer): a 401 sends Claude to its OWN OAuth (discovery on this wrapper's host, then a dynamic client
 * registration) and it reports the server as failed to register, where a 503 is a plain "failed to connect" and no OAuth starts.
 * The 401 stays for an address Ferretry never gave (nothing can heal that one).
 */
const signInAgain = (text: string): Response =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32_000, message: text } }), {
    status: 503,
    headers: { 'content-type': 'application/json', 'retry-after': '30' },
  });

/**
 * THE WRAPPER'S WHOLE BEHAVIOUR (the process around it only reads the control channel and serves HTTP):
 *
 * 1. A call is accepted only at `/w/<credential>` for a credential the daemon granted. The daemon hands over only the SHA-256
 *    DIGEST of each credential, and the call's credential is hashed and looked up, so nothing compares a secret byte by byte.
 * 2. The call goes to the server's own address with `Authorization: Bearer <token>` added. Only the transport's headers
 *    are copied over, so the ferret can neither choose its own `Authorization` nor learn the token: the token is in this
 *    object's memory and in the request to the server, nowhere else.
 * 3. A 401 asks the daemon for a new token ONCE and retries the call once; a second 401 is answered "sign in again" (503).
 * 4. The token's expiry, when the provider gave one, schedules a request for a new one after 80% of what is left.
 *
 * It holds no copy of record: the daemon's secret store is the source of truth and re-sends the token on every start.
 */
export class WrapperProxy {
  private readonly credentials = new Set<string>();
  private token: string | undefined;
  private refusal: string | undefined;
  private cancelAhead: (() => void) | undefined;
  private readonly waiters = new Set<() => void>();
  private asked: Promise<void> | undefined;

  constructor(private readonly deps: WrapperProxyDeps) {}

  /** A launch may call this server: the digest of its credential (the credential itself never reaches the wrapper). */
  grant(digest: string): void {
    this.credentials.add(digest);
  }

  revoke(digest: string): void {
    this.credentials.delete(digest);
  }

  /** A new token, and when it stops working (epoch milliseconds) if the provider said. */
  setToken(token: string, expiresAt?: number): void {
    this.token = token;
    this.refusal = undefined;
    this.settle();
    this.cancelAhead?.();
    this.cancelAhead = undefined;
    if (expiresAt === undefined) return;
    const left = expiresAt - this.deps.clock.nowMs();
    const delay = Math.max(WRAPPER_MIN_AHEAD_MS, Math.floor(left * MCP_WRAPPER_RENEW_SHARE));
    this.cancelAhead = this.deps.clock.after(delay, () => {
      this.cancelAhead = undefined;
      this.deps.ask('ahead');
    });
  }

  /** The sign-in cannot be renewed: forget the token, stop asking, and say why to every call. */
  unavailable(reason: string): void {
    this.token = undefined;
    this.refusal = reason;
    this.settle();
    this.cancelAhead?.();
    this.cancelAhead = undefined;
  }

  async handle(request: Request): Promise<Response> {
    const credential = mcpWrapperCredentialOf(new URL(request.url).pathname);
    if (credential === undefined || !this.credentials.has(credentialDigest(credential)))
      return sentence(401, 'This is not an address Ferretry gave this ferret.');
    if (request.method !== 'POST' && request.method !== 'GET' && request.method !== 'DELETE')
      return sentence(405, 'An MCP server is reached with POST, GET or DELETE.');
    if (this.refusal !== undefined) return signInAgain(this.refusal);
    const declared = Number(request.headers.get('content-length') ?? 0);
    if (declared > WRAPPER_MAX_BODY_BYTES) return sentence(413, 'That call is too large for an MCP server.');
    const body: Uint8Array<ArrayBuffer> | undefined =
      request.method === 'POST' ? new Uint8Array(await request.arrayBuffer()) : undefined;
    if (body !== undefined && body.byteLength > WRAPPER_MAX_BODY_BYTES)
      return sentence(413, 'That call is too large for an MCP server.');
    if (this.token === undefined) await this.renewed('ahead');
    if (this.token === undefined) return signInAgain(this.refusal ?? SIGN_IN_AGAIN);
    let answer = await this.forward(request, body, this.token);
    if (answer.status === 401) {
      await answer.body?.cancel();
      const before = this.token;
      await this.renewed('unauthorized');
      if (this.token === undefined) return signInAgain(this.refusal ?? SIGN_IN_AGAIN);
      // A new token is retried once; the same one would only be refused again.
      if (this.token === before) return signInAgain(SIGN_IN_AGAIN);
      answer = await this.forward(request, body, this.token);
      if (answer.status === 401) {
        await answer.body?.cancel();
        return signInAgain(SIGN_IN_AGAIN);
      }
    }
    return this.relay(answer);
  }

  private async forward(request: Request, body: Uint8Array<ArrayBuffer> | undefined, token: string): Promise<Response> {
    const headers = new Headers();
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    headers.set('authorization', `Bearer ${token}`);
    const abort = new AbortController();
    const cancelTimeout = this.deps.clock.after(WRAPPER_UPSTREAM_TIMEOUT_MS, () => abort.abort());
    const onClientGone = (): void => abort.abort();
    request.signal.addEventListener('abort', onClientGone, { once: true });
    try {
      return await this.deps.send(
        new Request(this.deps.upstream, {
          method: request.method,
          headers,
          ...(body === undefined ? {} : { body }),
          redirect: 'manual',
          signal: abort.signal,
        }),
      );
    } catch {
      return sentence(502, 'The MCP server could not be reached.');
    } finally {
      cancelTimeout();
    }
  }

  /** The server's answer to the ferret: its status, body and MCP headers, but not its framing or its own sign-in challenge. */
  private relay(answer: Response): Response {
    if (answer.status >= 300 && answer.status < 400)
      return sentence(502, 'The MCP server answered with a redirect, which Ferretry does not follow with a sign-in.');
    const headers = new Headers();
    for (const [name, value] of answer.headers) if (!DROPPED_RESPONSE_HEADERS.has(name)) headers.set(name, value);
    return new Response(answer.body, { status: answer.status, statusText: answer.statusText, headers });
  }

  /** Asks the daemon (once, however many calls wait) and waits for its answer, or for the wait to run out. */
  private async renewed(reason: McpWrapperRenewReason): Promise<void> {
    const arrived = new Promise<void>(resolve => {
      const done = (): void => {
        this.waiters.delete(done);
        cancel();
        resolve();
      };
      const cancel = this.deps.clock.after(WRAPPER_RENEW_WAIT_MS, done);
      this.waiters.add(done);
    });
    if (this.asked === undefined) {
      this.asked = arrived.finally(() => {
        this.asked = undefined;
      });
      this.deps.ask(reason);
    }
    await arrived;
  }

  private settle(): void {
    for (const done of [...this.waiters]) done();
  }
}
