import {
  allowedDestination,
  type AuthorizedOutcome,
  type CredentialPlacement,
  CredentialPlacementSchema,
  type OutboundHttpRequest,
  OutboundHttpRequestSchema,
  type SecretName,
} from '../../../contract/index.ts';
import { type Resolution, resolveSecret, type SecretCaller } from './resolve.ts';
import {
  hostOf,
  IGNORE_REFUSALS,
  type LimitRefusals,
  NO_LIMITS,
  refuseHost,
  type SecretLimitsSource,
} from './limits.ts';
import { SecretStoreError } from './types.ts';

/** What the transport could observe (today's `speedups/ports.ts` `OutboundOutcome`). */
export type OutboundOutcome =
  | { readonly kind: 'completion'; readonly payload: unknown }
  | { readonly kind: 'oversized' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'status'; readonly status: number; readonly retryAfterSeconds?: number }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'unreachable'; readonly cause?: unknown };

/** The network capability. The ONLY thing allowed to hold one with a credential in it is the authorizer. */
export interface OutboundTransport {
  send(request: OutboundHttpRequest): Promise<OutboundOutcome>;
}

/** The opening half of the vault, exactly as narrow as the authorizer needs. `SecretVault` satisfies it. */
export interface SecretValueSource {
  values(): Promise<ReadonlyMap<SecretName, string>>;
}

/**
 * THE FIFTH VAULT HOLDER. Read `docs/secrets.md` before changing anything here.
 *
 * The daemon's other four holders — the redactor, the use executor, the fleet launch environment and
 * the MCP sign-in service — each open the vault for one job and return nothing they read. This one has
 * one job too: put ONE named secret on ONE outbound HTTPS request to a host that secret is allowed to
 * reach, and hand back only what came back.
 *
 * WHAT IT GUARANTEES, and how:
 *
 * - **The value never leaves through a return.** {@link send} answers an {@link AuthorizedOutcome}: a
 *   status, a parsed reply, or a refusal kind. No branch carries the request it built.
 * - **The value only reaches an allowlisted host.** The caller names the hosts; the URL must be
 *   `https:` (or `http:` to this machine) and its host must be one of them, compared exactly, or nothing is sent. A caller that
 *   built a URL from configuration cannot point a Groq key at somebody else's server by accident.
 * - **The secret's own host limit holds too.** A secret that names hosts of its own (docs/secrets.md › Per-secret limits)
 *   is refused for any other host, whoever the caller says may be reached; a limits file that cannot be read refuses it. The limits asked are those of the secret the name RESOLVES to for the caller (a project's own, not the machine's it hides).
 * - **A reply that echoes the value is not a reply.** A provider that reflected the credential back
 *   (a debugging proxy, a misconfigured gateway) would otherwise hand it to a caller that may log or
 *   render the payload. Such a reply is reported `unreadable`, as if it had never parsed.
 * - **The caller cannot place a credential itself.** A request that already carries the credential
 *   header is refused, so the only credential on the wire is the one this class put there.
 *
 * WHAT IT DOES NOT DO: decide what a 401 means, retry, or budget. Those are the caller's.
 */
export class OutboundProviderAuthorizer {
  constructor(
    private readonly vault: SecretValueSource,
    private readonly transport: OutboundTransport,
    /** The secret's own host limit, on top of the hosts the caller names (empty = any, as before). */
    private readonly limits: SecretLimitsSource = NO_LIMITS,
    private readonly refusals: LimitRefusals = IGNORE_REFUSALS,
  ) {}

  async send(
    secretName: SecretName,
    allowlist: readonly string[],
    asked: OutboundHttpRequest,
    credentialPlacement: CredentialPlacement = DEFAULT_PLACEMENT,
    caller: SecretCaller = {},
  ): Promise<AuthorizedOutcome> {
    // What the caller passed is PARSED once into plain strings, numbers and records of our own, and only that copy is
    // checked and sent (S162): a getter, or an object standing in for the URL whose `toString` answers differently the
    // second time, cannot show the check one host and the send another. A request that does not parse is refused.
    const parsedRequest = OutboundHttpRequestSchema.safeParse(asked);
    const parsedPlacement = CredentialPlacementSchema.safeParse(credentialPlacement);
    if (!parsedRequest.success || !parsedPlacement.success) return { kind: 'refused' };
    const request = parsedRequest.data;
    const placement = parsedPlacement.data;
    const hostAllowlist = [...allowlist].map(String);
    if (!allowedDestination(request.url, hostAllowlist)) return { kind: 'refused' };
    if (carriesHeader(request.headers, placement.header)) return { kind: 'refused' };

    // The name resolves for THIS caller, by the one resolver, to one scoped secret (a ferret's, a project's or the
    // machine's); the limits asked are that secret's own, before any value is placed on a request. A name that resolves
    // to nothing has no limits to ask and is `secret_missing`.
    let resolution: Resolution;
    try {
      resolution = resolveSecret(secretName, caller, await this.vault.values());
    } catch (error) {
      if (error instanceof SecretStoreError) return { kind: 'vault_damaged' };
      throw error;
    }
    if (resolution.kind === 'refused') return { kind: 'secret_missing' };
    // THE SECRET'S OWN LIMIT: a host it is not limited to is refused by name.
    const why = refuseHost(this.limits, this.refusals, resolution.key, hostOf(request.url) ?? '');
    if (why !== undefined) return { kind: 'refused', why };
    const value = resolution.value.trim();
    if (value.length === 0) return { kind: 'secret_missing' };

    const credential = placement.scheme === undefined ? value : `${placement.scheme} ${value}`;
    const outcome = await this.transport.send({
      ...request,
      headers: { ...request.headers, [placement.header]: credential },
    });
    if (outcome.kind === 'completion' && echoes(outcome.payload, value)) return { kind: 'unreadable' };
    return outcome.kind === 'unreachable' ? { kind: 'unreachable' } : outcome;
  }
}

const DEFAULT_PLACEMENT: CredentialPlacement = { header: 'authorization', scheme: 'Bearer' };

function carriesHeader(headers: Readonly<Record<string, string>>, header: string): boolean {
  return Object.keys(headers).some(name => name.toLowerCase() === header.toLowerCase());
}

/** Whether a parsed reply contains the credential anywhere in its serialisation. */
function echoes(payload: unknown, value: string): boolean {
  return JSON.stringify(payload ?? null).includes(value);
}
