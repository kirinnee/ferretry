/**
 * One look at an address a person typed, to learn whether it asks for a sign-in: an unauthenticated MCP `initialize`,
 * and nothing else. A `401` (or any answer whose `WWW-Authenticate` offers a `Bearer` challenge) says the server signs
 * in; the add then records `auth: oauth` itself, so nobody has to know to tick a box.
 *
 * The rules are the sign-in's own (`lib/oauth/discovery.ts`): https, or http only to this machine; an address that
 * names a private or link-local IP LITERAL is not looked at (a typed address is not a request to aim this daemon at
 * its own network); no credentials are sent and none are taken from the address; no redirect is followed (the
 * adapter answers a 3xx as itself, so another host is never reached); and the whole look is bounded by a deadline.
 * A refused, unreachable or slow address answers `unreachable`: the server is still added as typed, never lost to a
 * probe. A NAME that resolves to a private address is not caught: the declared residual of docs/mcp-oauth.md.
 */
import { isPrivateLiteral } from './oauth/discovery.ts';
import type { McpOAuthHttp } from './oauth/ports.ts';

/** How long the one look may take. */
const MCP_PROBE_DEADLINE_MS = 10_000;

/** `oauth`: it asked for a sign-in. `open`: it answered without asking. `unreachable`: refused, no answer, or too slow. */
export type McpChallenge = 'oauth' | 'open' | 'unreachable';

export interface McpChallengeProbe {
  challenge(url: string): Promise<McpChallenge>;
}

const LOOPBACK = /^(?:localhost|\[::1\]|127(?:\.\d{1,3}){3})$/u;

/** Whether the address may be looked at at all. */
export function probeAllowed(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const address = new URL(url);
  if (address.username !== '' || address.password !== '' || address.hash !== '') return false;
  const host = address.hostname.replace(/\.+$/u, '').toLowerCase();
  if (host === '') return false;
  if (LOOPBACK.test(host)) return address.protocol === 'http:' || address.protocol === 'https:';
  return address.protocol === 'https:' && !isPrivateLiteral(host);
}

export class HttpChallengeProbe implements McpChallengeProbe {
  constructor(
    private readonly deps: {
      readonly http: McpOAuthHttp;
      /** Lets the network answer this address for the length of the look; the returned call takes it back. */
      readonly permit: (url: string) => () => void;
      /** A timer the host's clock drives (`kernel.clock.after`); the returned call cancels it. */
      readonly after: (delayMs: number, fn: () => void) => () => void;
      readonly deadlineMs?: number;
    },
  ) {}

  async challenge(url: string): Promise<McpChallenge> {
    if (!probeAllowed(url)) return 'unreachable';
    const release = this.deps.permit(url);
    let cancel: (() => void) | undefined;
    try {
      const deadline = new Promise<'unreachable'>(resolve => {
        cancel = this.deps.after(this.deps.deadlineMs ?? MCP_PROBE_DEADLINE_MS, () => resolve('unreachable'));
      });
      const look = this.deps.http
        .request({
          method: 'POST',
          url,
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Ferretry', version: '1' } },
          }),
        })
        .then(
          (response): McpChallenge =>
            response.status === 401 || /\bbearer\b/iu.test(response.header('www-authenticate') ?? '')
              ? 'oauth'
              : 'open',
          (): McpChallenge => 'unreachable',
        );
      return await Promise.race([look, deadline]);
    } finally {
      cancel?.();
      release();
    }
  }
}
