/**
 * The MCP wrapper (docs/mcp-oauth.md › One wrapper per server): a program of its own that a signed-in remote server's
 * ferrets talk to instead of the server. It holds the server's token IN MEMORY only, adds it to every call, and asks
 * the daemon to renew it. This file is the two ends' whole agreement: the control messages, the address a ferret is
 * given, and the words a server row shows when the wrapper has been parked.
 *
 * THE CONTROL CHANNEL is the child's own stdin (daemon → wrapper) and stdout (wrapper → daemon), one JSON object per
 * line. It is the only place the upstream token travels: never the child's argv, environment or a file.
 */
import { defineEvent } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** The program the daemon starts as `fyd --plugin-child mcp-wrapper` (a declared worker of this plugin). */
export const MCP_WRAPPER_PROGRAM = 'mcp-wrapper';

/** Where a wrapper listens: the host it binds (and a ferret dials) and its port (`0` = let the system pick, then it is remembered). */
export const McpWrapperAddressSchema = z.strictObject({
  host: z.string().min(1).max(253).default('127.0.0.1'),
  port: z.number().int().min(0).max(65_535).default(0),
  /** The host a FERRET dials when it is not the one the wrapper binds (a wrapper on another machine, a bind of `0.0.0.0`). */
  advertise: z.string().min(1).max(253).optional(),
});
export type McpWrapperAddress = z.infer<typeof McpWrapperAddressSchema>;

/** A credential a ferret holds for ONE wrapper: 32 random bytes, base64url. It is not the server's token and opens nothing else. */
export const McpWrapperCredentialSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);

/** Daemon → wrapper. */
export const McpWrapperCommandSchema = z.discriminatedUnion('type', [
  /** First and once: the server to proxy to and where to listen. The wrapper answers `ready`. */
  z.strictObject({
    type: z.literal('configure'),
    upstream: z.url(),
    host: z.string().min(1),
    port: z.number().int().min(0).max(65_535),
  }),
  /** The server's current token (a secret: it travels only here). `expiresAt` is epoch milliseconds, when the provider said. */
  z.strictObject({
    type: z.literal('token'),
    token: z.string().min(1).max(16_384),
    expiresAt: z.number().int().positive().optional(),
  }),
  /** The sign-in can no longer be renewed: the wrapper forgets its token and answers a call with `reason`. */
  z.strictObject({ type: z.literal('unavailable'), reason: z.string().min(1).max(512) }),
  z.strictObject({ type: z.literal('grant'), credential: McpWrapperCredentialSchema }),
  z.strictObject({ type: z.literal('revoke'), credential: McpWrapperCredentialSchema }),
]);
export type McpWrapperCommand = z.infer<typeof McpWrapperCommandSchema>;

/** Why a wrapper asks for a token: it is part-way through its lifetime, or the server answered a call with 401. */
export const McpWrapperRenewReasonSchema = z.enum(['ahead', 'unauthorized']);
export type McpWrapperRenewReason = z.infer<typeof McpWrapperRenewReasonSchema>;

/** Wrapper → daemon. Never a token, never a credential. */
export const McpWrapperEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready'), port: z.number().int().min(1).max(65_535) }),
  z.strictObject({ type: z.literal('renew'), reason: McpWrapperRenewReasonSchema }),
]);
export type McpWrapperEvent = z.infer<typeof McpWrapperEventSchema>;

/** The path prefix a ferret's address carries before its credential: `http://<host>:<port>/w/<credential>`. */
export const MCP_WRAPPER_PATH = '/w/';

/** The address one ferret's config names for a wrapper. The credential is in the path so every harness (even one that can only be given a `url`) can hold it. */
export const mcpWrapperUrl = (host: string, port: number, credential: string): string =>
  `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}${MCP_WRAPPER_PATH}${credential}`;

/** The credential in a request path, or `undefined` when the path is not a wrapper address. */
export function mcpWrapperCredentialOf(pathname: string): string | undefined {
  if (!pathname.startsWith(MCP_WRAPPER_PATH)) return undefined;
  const credential = pathname.slice(MCP_WRAPPER_PATH.length).split('/', 1)[0] ?? '';
  return McpWrapperCredentialSchema.safeParse(credential).success ? credential : undefined;
}

/** What a server row says about its wrapper. `parked`: it kept stopping, so it is not restarted until the server is signed in again. */
export const McpWrapperStatusSchema = z.strictObject({
  state: z.enum(['running', 'parked']),
  reason: z.string().max(512).optional(),
});
export type McpWrapperStatus = z.infer<typeof McpWrapperStatusSchema>;

/** A wrapper that stops this many times in this long is parked, not restarted again. */
export const MCP_WRAPPER_CRASH_LIMIT = { crashes: 3, windowMs: 10 * 60_000 } as const;

/** The wrapper asks for a new token after this share of the time the token has left. */
export const MCP_WRAPPER_RENEW_SHARE = 0.8;

/** How often the daemon checks that every grant still belongs to a running ferret that still binds its server. */
export const MCP_WRAPPER_SWEEP_MS = 30_000;

/** A grant ends within this long of its ferret stopping, moving or the server being signed out, even if the event that said so was dropped (two sweeps). */
export const MCP_WRAPPER_GRANT_END_BOUND_MS = 60_000;

/**
 * Running ferrets whose launch would bind this server now but hold no live grant for it, so they cannot call it until
 * they restart (docs/mcp-oauth.md › A ferret that outlives its token). MCP publishes it when a sign-in FINISHES (not a
 * renewal), a parked wrapper comes back, or a wrapper had to move port; Warden lists each ferret
 * that is still behind in its status; it restarts nobody (the owner or the lead uses Restart). Names and ids only: never a token,
 * a credential or an address.
 */
export const McpFerretsBehind = defineEvent(
  'mcp.ferrets-behind',
  z.strictObject({
    /** The server's component name. */
    server: z.string().min(1).max(256),
    /** Why the ferrets are behind: the sign-in finished, a parked wrapper came back, or the wrapper moved to a new port. */
    reason: z.enum(['signed-in', 'unparked', 'moved']),
    /** The ferrets (ids) that hold no live grant for it. */
    ferrets: z.array(z.string().min(1).max(256)).min(1).max(1024),
  }),
);
