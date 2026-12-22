/**
 * Signing in to a remote MCP server, with this daemon as the OAuth client (`docs/mcp-oauth.md`).
 *
 * ## The properties everything else serves
 *
 * - **A token goes from the provider into a store and nowhere else.** Nothing this service answers has
 *   a field a token could occupy — the answers are the protocol's `McpOAuth*` shapes — and every refusal
 *   is a sentence chosen here, never text a provider or a pasted address supplied.
 * - **Only the ACCESS token is an ordinary secret.** It goes into the daemon's secret store because the
 *   launch has to resolve it into the runtime. The REFRESH token and any CLIENT SECRET go into a
 *   daemon-internal store ({@link McpOAuthServiceDeps.internal}) that no route lists, `use` cannot spend
 *   and `${secret:…}` cannot resolve: only this service reads them, and only to send them to the
 *   provider that issued them.
 * - **A token is bound to the server it was issued for.** Its secret name is derived from the component
 *   AND the server's canonical address (`mcpOAuthSecretNames`), so a component whose `url` changes names
 *   a secret nobody holds and its launch is refused — the old server's token is never sent to the new one.
 * - **A code from one provider can finish only a flow with that provider.** Each authorization server
 *   gets its own callback path (`mcpOAuthRedirectPath`), and `iss` is REQUIRED when the provider says it
 *   sends one (RFC 9207).
 *
 * ## No timer
 *
 * A flow that nobody finishes is dropped the next time anything looks at it after it expires, and a
 * token is refreshed only when a launch is about to use it ({@link McpOAuthService.refreshForLaunch}),
 * once per server however many launches ask at the same moment.
 */

import {
  isLoopbackHost,
  MCP_OAUTH_LOOPBACK_HOST,
  MCP_OAUTH_LOOPBACK_PATH,
  type McpOAuthCompleteRequest,
  type McpOAuthCompletion,
  type McpOAuthConnection,
  type McpOAuthFlow,
  type McpOAuthFlowCancelled,
  type McpOAuthOrigin,
  type McpOAuthRefreshed,
  type McpOAuthRefreshOutcome,
  type McpOAuthSignedOut,
  type McpOAuthStartRequest,
  mcpOAuthRedirectPath,
  mcpOAuthSecretNames,
  parseMcpProjectSubject,
  sha256Hex,
} from '../../../contract/index.ts';
import { type SecretName, type SecretSummary, secretReference } from '@ferretry/core-vault/contract';
import { mcpServerAddress } from '@ferretry/std';
import { checkCallback, pwaRedirectUri } from './callback.ts';
import {
  type AuthorizationServer,
  authorizationServerFrom,
  authorizationServerMetadataUrls,
  bearerChallenge,
  DiscoveryRefusal,
  endpointAllowed,
  type ProtectedResource,
  protectedResourceFrom,
  protectedResourceMetadataUrls,
  requestedScope,
} from './discovery.ts';
import type { SignInNeed } from '../sign-in-asks/service.ts';
import type { McpDiscoveryRecorder } from '../reach.ts';
import { flowIdentifier, flowState, pkcePair } from './pkce.ts';
import {
  type McpOAuthClientAuth,
  type McpOAuthClock,
  type McpOAuthCrypto,
  type McpOAuthHttp,
  type McpOAuthHttpRequest,
  type McpOAuthHttpResponse,
  type McpOAuthPendingFlow,
  type McpOAuthRecord,
  type McpOAuthRegistration,
  type McpOAuthSecretValues,
  type McpOAuthSecretWriter,
  type McpOAuthServer,
  type McpOAuthServers,
  type McpOAuthStateDocument,
  type McpOAuthStateStore,
  type McpOAuthStaticClient,
  McpOAuthUnreachable,
} from './ports.ts';
import {
  firstRegistrationAttempt,
  MAX_REGISTRATION_ATTEMPTS,
  nextRegistrationAttempt,
  type RegistrationAttempt,
  type RegistrationAuth,
  registrationAnswer,
  registrationMetadata,
  registrationRefusal,
  unreachableSentence,
} from './registration.ts';
import { tokenAnswer, tokenRefusal } from './tokens.ts';

/** How long a person has to finish a sign-in. */
export const MCP_OAUTH_FLOW_TTL_MS = 10 * 60 * 1000;

/** A token this close to its expiry is refreshed before a launch uses it. */
const MCP_OAUTH_REFRESH_MARGIN_MS = 60 * 1000;

/** At most this many sign-ins in flight; the oldest is dropped to make room. */
export const MAX_PENDING_FLOWS = 16;

/** At most this many client registrations kept per component; the oldest is forgotten. */
export const MAX_REGISTRATIONS_PER_COMPONENT = 4;

/** The ephemeral range a loopback redirect's port is drawn from (RFC 8252 §7.3, RFC 6335). */
const EPHEMERAL_PORT_BASE = 49152;
const EPHEMERAL_PORT_SPAN = 16384;

/** The name a client registers under. */
const CLIENT_NAME = 'Ferretry';

/** Why a call may not go ahead, in words, with a code a client branches on. */
export type McpOAuthRefusalCode =
  | 'mcp_auth_unknown_component'
  | 'mcp_auth_not_oauth'
  | 'mcp_auth_insecure_server'
  | 'mcp_auth_bad_redirect'
  | 'mcp_auth_discovery'
  | 'mcp_auth_registration'
  | 'mcp_auth_unknown_flow'
  | 'mcp_auth_callback'
  | 'mcp_auth_exchange'
  | 'mcp_auth_cannot_refresh';

export class McpOAuthRefusal extends Error {
  constructor(
    readonly code: McpOAuthRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = 'McpOAuthRefusal';
  }
}

/**
 * A store this service both writes and reads: the daemon-internal one (`state/mcp/oauth-secrets.json`, sealed). It
 * lists names only — a sealed document keeps no summary — and nothing but this service is ever handed it.
 * It opens ONE named value at a time, the one being spent, so no other server's token or client secret is decrypted.
 */
export interface McpOAuthInternalSecrets {
  value(name: SecretName): Promise<string | undefined>;
  list(): Promise<readonly Pick<SecretSummary, 'name'>[]>;
  put(name: SecretName, value: string): Promise<unknown>;
  remove(name: SecretName): Promise<boolean>;
}

export interface McpOAuthServiceDeps {
  readonly servers: McpOAuthServers;
  readonly http: McpOAuthHttp;
  readonly crypto: McpOAuthCrypto;
  readonly clock: McpOAuthClock;
  readonly state: McpOAuthStateStore;
  /** The daemon's ordinary secret store's write half: the ACCESS token, which a launch resolves. */
  readonly secrets: McpOAuthSecretWriter;
  /** The ordinary store's open half: read only to revoke an access token at sign-out. */
  readonly values: McpOAuthSecretValues;
  /** The daemon-internal store: refresh tokens and client secrets, which nothing but this reads. */
  readonly internal: McpOAuthInternalSecrets;
  /** Told which hosts discovery named, once each passed the endpoint rule, and when a flow ends (`lib/reach.ts`). */
  readonly reach?: McpDiscoveryRecorder;
  /** Told after a refresh filed a new access token, so a running wrapper is handed it before a 401 costs it a call. */
  readonly onRefreshed?: (component: string) => void;
  /** Told when the provider REFUSED a renewal (`invalid_grant`), so only a new sign-in helps. Never for a transient failure (no answer, a 5xx). */
  readonly onNeedsSignIn?: (component: string) => void | Promise<void>;
  readonly onSignedIn?: (component: string) => void | Promise<void>;
}

/** What discovery found for one server. */
interface Discovered {
  readonly resource: string;
  readonly server: AuthorizationServer;
  readonly scope?: string;
}

const FORM = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' } as const;

/** A component's sign-in belongs to the machine. */
const GLOBAL: McpOAuthOrigin = { kind: 'global' };

/** Why a renewal failed, in fixed words (never the provider's own text): "Renew failed: refused". */
const renewReason = (error: string): string =>
  error === 'invalid_grant' ? 'refused' : error === 'unreachable' ? 'no answer' : 'provider error';

const iso = (milliseconds: number): string => new Date(milliseconds).toISOString();

/** A URL as a person reads it: its host. */
const hostOf = (url: string): string => new URL(url).host;

/**
 * The internal name a registration's client secret rests under: bound to the component, the provider and
 * the redirect it was issued for, so two registrations never share one.
 */
const clientSecretName = (component: string, issuer: string, redirectUri: string): SecretName =>
  `MCP_CLIENT_${sha256Hex(`${component}\n${issuer}\n${redirectUri}`).slice(0, 24).toUpperCase()}`;

/** Just the client-authentication fields, so a registration's carry into its flow and its record unchanged. */
const clientAuthOf = (source: McpOAuthClientAuth): McpOAuthClientAuth => ({
  ...(source.tokenAuth === undefined ? {} : { tokenAuth: source.tokenAuth }),
  ...(source.clientSecretRef === undefined ? {} : { clientSecretRef: source.clientSecretRef }),
});

/** RFC 6749 §2.3.1: each half form-encoded before the Basic credential is built. */
const formEncoded = (value: string): string => encodeURIComponent(value).replaceAll('%20', '+');

/** What a person is told when the sheet will ask for a pasted address instead of coming back on its own. */
const PASTE_NOTE =
  'This provider does not send you back to Ferretry automatically, so you will paste an address instead.';

/** The client authentication to ask for first: none, unless the provider says it takes no public clients. */
const firstAuth = (server: AuthorizationServer): RegistrationAuth => {
  const supported = server.tokenAuthMethods;
  if (supported === undefined || supported.includes('none')) return 'none';
  if (supported.includes('client_secret_post')) return 'client_secret_post';
  return supported.includes('client_secret_basic') ? 'client_secret_basic' : 'none';
};

/** A server a bearer token may be sent to: HTTPS, or plain HTTP only on this machine. */
const secureServer = (url: string): boolean => {
  const parsed = new URL(url);
  return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
};

/** What a token or revocation request needs to know about the client it speaks for: a flow and a record are both one. */
type ClientIdentity = McpOAuthClientAuth &
  Pick<McpOAuthRecord, 'clientId' | 'hasClientSecret' | 'issuer' | 'redirectUri'>;

/** A request that got no HTTP answer: which host, and the transport's code for why. Never the address. */
class Unanswered extends Error {
  constructor(
    readonly host: string,
    readonly reason: string,
  ) {
    super(`no answer from ${host} (${reason})`);
    this.name = 'Unanswered';
  }
}

export class McpOAuthService {
  private readonly flows = new Map<string, McpOAuthPendingFlow>();
  /** One refresh per component in flight, so concurrent launches spend a refresh token once. */
  private readonly refreshing = new Map<string, Promise<McpOAuthRefreshOutcome>>();
  /** Every change to the state document and the stores is serialised: all are read-modify-write. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: McpOAuthServiceDeps) {}

  // ── Reads ──────────────────────────────────────────────────────────────────────────────────────

  /** Every MCP component that must sign in, and every stored sign-in (a project server's too), with where each stands. */
  async connections(): Promise<readonly McpOAuthConnection[]> {
    const [servers, document, stored, internal] = await Promise.all([
      this.deps.servers.list(),
      this.deps.state.read(),
      this.deps.secrets.list(),
      this.deps.internal.list(),
    ]);
    const held = new Set([...stored, ...internal].map(summary => summary.name));
    const byComponent = new Map(servers.map(server => [server.component, server]));
    const components = new Set([
      ...servers
        .filter(server => server.url !== undefined && server.auth === 'oauth' && server.optional !== true)
        .map(server => server.component),
      ...Object.keys(document.connections),
    ]);
    return [...components]
      .sort((left, right) => left.localeCompare(right))
      .map(component =>
        this.connectionOf(component, document.connections[component], held, byComponent.get(component)),
      );
  }

  /**
   * Where one sign-in stands, for the server the component names NOW. A record for another address
   * reads as needing a new sign-in — and the materialiser, naming the secret by the current address,
   * finds none, so nothing is sent.
   */
  private connectionOf(
    component: string,
    record: McpOAuthRecord | undefined,
    held: ReadonlySet<string>,
    server: McpOAuthServer | undefined,
  ): McpOAuthConnection {
    const url = server?.url ?? record?.serverUrl;
    const origin = server?.origin ?? (parseMcpProjectSubject(component) === null ? GLOBAL : { kind: 'repo' as const });
    const renewError = record?.lastRenewError === undefined ? {} : { lastRenewError: record.lastRenewError };
    const names = url === undefined ? undefined : mcpOAuthSecretNames(component, url);
    const secrets = names === undefined || !held.has(names.access) ? [] : [names.access];
    const moved =
      record !== undefined && url !== undefined && mcpServerAddress(url) !== mcpServerAddress(record.serverUrl);
    const renewsItself = record?.renewable === true && names !== undefined && held.has(names.refresh);
    if (record === undefined || names === undefined || moved || record.needsSignIn === true || !held.has(names.access))
      return {
        component,
        state: 'needs-sign-in',
        ...(record === undefined ? {} : { issuer: hostOf(record.issuer) }),
        renewable: false,
        origin,
        // A refused refresh still expires: the evening prompt needs that fact, never the old credential. A carried-over
        // sign-in whose access token is absent but whose refresh token is held renews at its next launch
        // (`refreshForLaunch`), so it expires for nobody and carries no expiry.
        ...(record?.expiresAt === undefined || moved || (record.needsSignIn !== true && renewsItself)
          ? {}
          : { expiresAt: record.expiresAt }),
        ...renewError,
        secrets,
      };
    const renewable = record.renewable && held.has(names.refresh);
    const expired = record.expiresAt !== undefined && Date.parse(record.expiresAt) <= this.deps.clock.now();
    return {
      component,
      state: expired ? 'expired' : 'signed-in',
      issuer: hostOf(record.issuer),
      signedInAt: record.signedInAt,
      ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
      renewable,
      origin,
      ...renewError,
      ...(record.scope === undefined ? {} : { scope: record.scope }),
      secrets,
    };
  }

  // ── Start ──────────────────────────────────────────────────────────────────────────────────────

  async start(component: string, request: McpOAuthStartRequest): Promise<McpOAuthFlow> {
    const server = await this.serverOf(component);
    const serverUrl = server.url as string;
    let pwaOrigin: string | undefined;
    if (request.redirectUri !== undefined) {
      const checked = pwaRedirectUri(request.redirectUri);
      if (checked === undefined)
        throw new McpOAuthRefusal(
          'mcp_auth_bad_redirect',
          'That return address is not a Ferretry sign-in page, so no sign-in was started.',
        );
      pwaOrigin = new URL(checked).origin;
    }
    // The hosts discovery names are kept under THIS flow's id and expire with THIS flow, whatever other flows of the
    // component are doing; a start that fails anywhere below gives up its own and nobody else's.
    const flowId = flowIdentifier(this.deps.crypto);
    const expiresAt = this.deps.clock.now() + MCP_OAUTH_FLOW_TTL_MS;
    try {
      const flow = await this.begin(flowId, expiresAt, component, server, serverUrl, pwaOrigin);
      this.admit(flow);
      return this.flowView(flow);
    } catch (error) {
      this.deps.reach?.release(flowId);
      throw error;
    }
  }

  private async begin(
    flowId: string,
    expiresAt: number,
    component: string,
    server: McpOAuthServer,
    serverUrl: string,
    pwaOrigin: string | undefined,
  ): Promise<McpOAuthPendingFlow> {
    const discovered = await this.discover(flowId, expiresAt, serverUrl);
    const path = mcpOAuthRedirectPath(discovered.server.issuer);
    const registered =
      server.client === undefined
        ? await this.register(component, discovered, pwaOrigin === undefined ? undefined : `${pwaOrigin}${path}`)
        : await this.preRegistered(component, server.client, discovered.server, pwaOrigin !== undefined);
    const pkce = await pkcePair(this.deps.crypto);
    const state = flowState(this.deps.crypto);
    const authorize = new URL(discovered.server.authorizationEndpoint);
    const parameters: Record<string, string> = {
      response_type: 'code',
      client_id: registered.registration.clientId,
      redirect_uri: registered.registration.redirectUri,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      state,
      resource: discovered.resource,
      ...(discovered.scope === undefined ? {} : { scope: discovered.scope }),
    };
    for (const [key, value] of Object.entries(parameters)) authorize.searchParams.set(key, value);
    return {
      flowId,
      component,
      mode: registered.registration.paste === true ? 'paste' : 'pwa',
      redirectUri: registered.registration.redirectUri,
      state,
      verifier: pkce.verifier,
      issuer: discovered.server.issuer,
      requireIss: discovered.server.issParameterSupported,
      serverUrl,
      tokenEndpoint: discovered.server.tokenEndpoint,
      ...(discovered.server.revocationEndpoint === undefined
        ? {}
        : { revocationEndpoint: discovered.server.revocationEndpoint }),
      clientId: registered.registration.clientId,
      hasClientSecret: registered.registration.hasClientSecret,
      ...clientAuthOf(registered.registration),
      resource: discovered.resource,
      ...(discovered.scope === undefined ? {} : { scope: discovered.scope }),
      authorizeUrl: authorize.toString(),
      expiresAt,
      ...(registered.note === undefined ? {} : { note: registered.note }),
    };
  }

  /** One sign-in per component: a new start replaces the old one, whose code can then finish nothing. */
  private admit(flow: McpOAuthPendingFlow): void {
    // The old flow of this component goes first, and gives up its own hosts (the new flow keeps its own).
    for (const [id, pending] of this.flows) if (pending.component === flow.component) this.end(id);
    this.prune();
    while (this.flows.size >= MAX_PENDING_FLOWS) this.end(this.flows.keys().next().value as string);
    this.flows.set(flow.flowId, flow);
  }

  private prune(): void {
    const now = this.deps.clock.now();
    for (const [id, flow] of this.flows) if (flow.expiresAt <= now) this.end(id);
  }

  /** A flow is over: forget it, and the hosts its discovery named. */
  private end(flowId: string): boolean {
    const flow = this.flows.get(flowId);
    if (flow !== undefined) this.deps.reach?.release(flowId);
    return this.flows.delete(flowId);
  }

  /**
   * The flow as the browser sees it. `issuer` is the host of the page the link actually OPENS, which
   * may differ from the authorization server's identifier — a person is told where they are going.
   */
  private flowView(flow: McpOAuthPendingFlow): McpOAuthFlow {
    return {
      flowId: flow.flowId,
      component: flow.component,
      authorizeUrl: flow.authorizeUrl,
      mode: flow.mode,
      redirectUri: flow.redirectUri,
      issuer: hostOf(flow.authorizeUrl),
      expiresAt: iso(flow.expiresAt),
      ...(flow.note === undefined ? {} : { note: flow.note }),
    };
  }

  private async serverOf(component: string): Promise<McpOAuthServer> {
    const server = (await this.deps.servers.list()).find(entry => entry.component === component);
    if (server === undefined)
      throw new McpOAuthRefusal(
        'mcp_auth_unknown_component',
        (await this.deps.servers.missing?.(component)) ?? `There is no MCP server named “${component}” here.`,
      );
    if (server.url === undefined || server.auth !== 'oauth')
      throw new McpOAuthRefusal(
        'mcp_auth_not_oauth',
        `“${component}” is not a remote server that signs in. Turn on “Signs in with OAuth” for it first.`,
      );
    // Its token will travel in a header to this address on every launch: never in cleartext.
    if (!secureServer(server.url))
      throw new McpOAuthRefusal(
        'mcp_auth_insecure_server',
        `“${component}” is reached over plain HTTP, so a sign-in would send its token unencrypted. Use its https:// address.`,
      );
    return server;
  }

  // ── Discovery ──────────────────────────────────────────────────────────────────────────────────

  private async discover(flowId: string, expiresAt: number, serverUrl: string): Promise<Discovered> {
    try {
      const challenge = await this.challengeOf(serverUrl);
      const resource = await this.protectedResource(flowId, expiresAt, serverUrl, challenge.resourceMetadata);
      // A server with no resource metadata is its own authorization server (MCP 2025-03-26). A named one is reachable
      // for this flow only, and only because it passed `endpointAllowed` in `protectedResourceFrom`.
      const issuer = resource?.issuer ?? new URL(serverUrl).origin;
      if (resource !== undefined) this.deps.reach?.discovered(flowId, issuer, expiresAt);
      const server = await this.authorizationServer(issuer, serverUrl);
      for (const endpoint of [server.tokenEndpoint, server.registrationEndpoint, server.revocationEndpoint])
        if (endpoint !== undefined) this.deps.reach?.discovered(flowId, endpoint, expiresAt);
      const scope = requestedScope(challenge, resource);
      return {
        resource: resource?.resource ?? mcpServerAddress(serverUrl),
        server,
        ...(scope === undefined ? {} : { scope }),
      };
    } catch (error) {
      if (error instanceof DiscoveryRefusal) throw new McpOAuthRefusal('mcp_auth_discovery', error.message);
      if (error instanceof Unanswered)
        throw new McpOAuthRefusal(
          'mcp_auth_discovery',
          unreachableSentence(error.host, error.reason, 'find out how this server signs in'),
        );
      throw new McpOAuthRefusal(
        'mcp_auth_discovery',
        'Ferretry could not reach the server to find out how it signs in. Check its address and try again.',
      );
    }
  }

  /** One unauthenticated MCP `initialize`; a `401`'s challenge says where the metadata is. */
  private async challengeOf(serverUrl: string): Promise<ReturnType<typeof bearerChallenge>> {
    const response = await this.send({
      method: 'POST',
      url: serverUrl,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: CLIENT_NAME, version: '1' },
        },
      }),
    });
    return response.status === 401 ? bearerChallenge(response.header('www-authenticate')) : {};
  }

  private async protectedResource(
    flowId: string,
    expiresAt: number,
    serverUrl: string,
    named: string | undefined,
  ): Promise<ProtectedResource | undefined> {
    const allowed = named !== undefined && endpointAllowed(named, serverUrl) ? named : undefined;
    // The server named this address itself (RFC 9728 lets it be anywhere), and it passed the endpoint rule.
    if (allowed !== undefined) this.deps.reach?.discovered(flowId, allowed, expiresAt);
    const candidates = allowed === undefined ? protectedResourceMetadataUrls(serverUrl) : [allowed];
    for (const url of candidates) {
      const response = await this.get(url);
      if (response.status === 200) return protectedResourceFrom(response.text, serverUrl);
    }
    return undefined;
  }

  private async authorizationServer(issuer: string, serverUrl: string): Promise<AuthorizationServer> {
    for (const url of authorizationServerMetadataUrls(issuer)) {
      const response = await this.get(url);
      if (response.status === 200) return authorizationServerFrom(response.text, issuer, serverUrl);
    }
    throw new DiscoveryRefusal('The server does not describe how to sign in to it, so Ferretry cannot sign in.');
  }

  private async get(url: string): Promise<McpOAuthHttpResponse> {
    return await this.send({ method: 'GET', url, headers: { accept: 'application/json' } });
  }

  /** One request. No answer at all raises {@link Unanswered}, naming the host and the kind of failure. */
  private async send(request: McpOAuthHttpRequest): Promise<McpOAuthHttpResponse> {
    try {
      return await this.deps.http.request(request);
    } catch (error) {
      throw new Unanswered(hostOf(request.url), error instanceof McpOAuthUnreachable ? error.reason : 'UNKNOWN');
    }
  }

  // ── Registration ───────────────────────────────────────────────────────────────────────────────

  /**
   * A loopback redirect, `http://localhost:<port>/callback`, on a random ephemeral port (RFC 8252 §7.3)
   * that no other provider's held registration uses: the PORT is what keeps one provider's code from
   * finishing a sign-in with another here, as the per-provider path does for the PWA's address.
   */
  private async loopbackRedirect(issuer: string): Promise<string> {
    const document = await this.deps.state.read();
    const taken = new Set(
      Object.values(document.registrations)
        .flat()
        .filter(entry => entry.paste === true && entry.issuer !== issuer)
        .map(entry => (URL.canParse(entry.redirectUri) ? new URL(entry.redirectUri).port : '')),
    );
    let port = 0;
    for (let draw = 0; draw < 32 && (port === 0 || taken.has(String(port))); draw += 1) {
      const [high, low] = this.deps.crypto.randomBytes(2);
      port = EPHEMERAL_PORT_BASE + ((((high as number) << 8) | (low as number)) % EPHEMERAL_PORT_SPAN);
    }
    return `http://${MCP_OAUTH_LOOPBACK_HOST}:${String(port)}${MCP_OAUTH_LOOPBACK_PATH}`;
  }

  /**
   * A client registration for this provider: the one already held for this redirect, or a new one
   * (RFC 7591). `redirectUri` undefined asks for the paste (loopback) way; a held loopback registration
   * for the provider is reused rather than drawing a new port every time.
   *
   * A provider that refuses is asked again a few ways at most (`registration.ts` › the ladder) — a
   * `localhost` address among them, which makes the flow a paste flow, and the person is told why in
   * `note`. One that refuses every way is refused with its own reason, its status and its host.
   */
  private async register(
    component: string,
    discovered: Discovered,
    redirectUri: string | undefined,
  ): Promise<{ registration: McpOAuthRegistration; note?: string }> {
    const server = discovered.server;
    const held = (await this.deps.state.read()).registrations[component] ?? [];
    const heldLoopback = held.find(entry => entry.issuer === server.issuer && entry.paste === true);
    const existing =
      redirectUri === undefined
        ? heldLoopback
        : held.find(entry => entry.issuer === server.issuer && entry.redirectUri === redirectUri);
    if (existing !== undefined) return { registration: existing };
    const endpoint = server.registrationEndpoint;
    if (endpoint === undefined)
      throw new McpOAuthRefusal(
        'mcp_auth_registration',
        'This server’s sign-in provider does not let new apps register. If you registered an app with it by hand, put its client id in this server’s “oauth” settings (docs/mcp-oauth.md); otherwise Ferretry cannot sign in to it yet.',
      );
    const tried: RegistrationAttempt[] = [];
    let attempt: RegistrationAttempt = {
      ...firstRegistrationAttempt(redirectUri === undefined ? 'loopback' : 'pwa'),
      auth: firstAuth(server),
    };
    let loopback: string | undefined;
    for (;;) {
      const fellBack = attempt.redirect === 'loopback' && redirectUri !== undefined;
      if (fellBack && heldLoopback !== undefined) return { registration: heldLoopback, note: PASTE_NOTE };
      if (attempt.redirect === 'loopback') loopback ??= await this.loopbackRedirect(server.issuer);
      const target = attempt.redirect === 'pwa' ? (redirectUri as string) : (loopback as string);
      tried.push(attempt);
      const answer = await this.requestRegistration(endpoint, target, attempt, discovered.scope);
      if (answer.kind === 'registered') {
        const registration: McpOAuthRegistration = {
          issuer: server.issuer,
          redirectUri: target,
          clientId: answer.clientId,
          hasClientSecret: answer.clientSecret !== undefined,
          ...(answer.tokenAuth === undefined ? {} : { tokenAuth: answer.tokenAuth }),
          ...(attempt.redirect === 'loopback' ? { paste: true as const } : {}),
        };
        await this.keep(component, registration, answer.clientSecret);
        return { registration, ...(fellBack ? { note: PASTE_NOTE } : {}) };
      }
      const next =
        answer.kind === 'rejected' && tried.length < MAX_REGISTRATION_ATTEMPTS
          ? nextRegistrationAttempt(attempt, answer)
          : undefined;
      if (next === undefined)
        throw new McpOAuthRefusal('mcp_auth_registration', registrationRefusal(hostOf(endpoint), answer, tried));
      attempt = next;
    }
  }

  /** Files a new registration, and its client secret in the internal store, keeping at most a few per component. */
  private async keep(
    component: string,
    registration: McpOAuthRegistration,
    clientSecret: string | undefined,
  ): Promise<void> {
    await this.exclusive(async () => {
      if (clientSecret !== undefined)
        await this.deps.internal.put(
          clientSecretName(component, registration.issuer, registration.redirectUri),
          clientSecret,
        );
      const document = await this.deps.state.read();
      const all = [...(document.registrations[component] ?? []), registration];
      // Bounded: a caller trying many PWA origins cannot grow this file, or the provider's client list,
      // without limit. A forgotten registration's client secret is forgotten with it.
      // The registration the live sign-in refreshes through is never the one dropped: forgetting it (and
      // its client secret) would leave the sign-in reading "signed in" while every refresh failed.
      const live = document.connections[component];
      const inUse = (entry: McpOAuthRegistration): boolean =>
        live !== undefined && entry.issuer === live.issuer && entry.redirectUri === live.redirectUri;
      const excess = Math.max(0, all.length - MAX_REGISTRATIONS_PER_COMPONENT);
      const dropped = all.filter(entry => !inUse(entry)).slice(0, excess);
      for (const entry of dropped)
        if (entry.hasClientSecret)
          await this.deps.internal.remove(clientSecretName(component, entry.issuer, entry.redirectUri));
      await this.deps.state.write({
        ...document,
        registrations: { ...document.registrations, [component]: all.filter(entry => !dropped.includes(entry)) },
      });
    });
  }

  private async requestRegistration(
    endpoint: string,
    redirectUri: string,
    attempt: RegistrationAttempt,
    scope: string | undefined,
  ): Promise<ReturnType<typeof registrationAnswer>> {
    const metadata = registrationMetadata(attempt, redirectUri, CLIENT_NAME, scope);
    const sent = metadata.token_endpoint_auth_method as RegistrationAuth | undefined;
    try {
      const response = await this.send({
        method: 'POST',
        url: endpoint,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(metadata),
      });
      return registrationAnswer(response.status, response.text, sent);
    } catch (error) {
      return { kind: 'unreachable', reason: error instanceof Unanswered ? error.reason : 'UNKNOWN' };
    }
  }

  /**
   * A client somebody registered with the provider by hand (`McpOAuthStaticClient`): nothing is sent to
   * register, and the return address is the one they registered — `http://localhost:<callbackPort>/callback`,
   * or a fresh loopback port for a provider that takes any (RFC 8252 §7.3) — so the flow is a paste flow.
   * Its secret stays in the ordinary store, under the name the configuration gave; a missing one is said
   * before the person is sent anywhere.
   */
  private async preRegistered(
    component: string,
    client: McpOAuthStaticClient,
    server: AuthorizationServer,
    askedForPwa: boolean,
  ): Promise<{ registration: McpOAuthRegistration; note?: string }> {
    const secret = client.clientSecret;
    if (secret !== undefined && !(await this.deps.secrets.list()).some(summary => summary.name === secret))
      throw new McpOAuthRefusal(
        'mcp_auth_registration',
        `“${component}” names its client secret as ${secretReference(secret)}, which the secret store does not hold. Add it in Settings → Secrets, then sign in again.`,
      );
    const redirectUri =
      client.callbackPort === undefined
        ? await this.loopbackRedirect(server.issuer)
        : `http://${MCP_OAUTH_LOOPBACK_HOST}:${String(client.callbackPort)}${MCP_OAUTH_LOOPBACK_PATH}`;
    const supported = server.tokenAuthMethods;
    const basicOnly = supported?.includes('client_secret_basic') === true && !supported.includes('client_secret_post');
    return {
      registration: {
        issuer: server.issuer,
        redirectUri,
        paste: true,
        clientId: client.clientId,
        hasClientSecret: secret !== undefined,
        ...(secret === undefined ? {} : { clientSecretRef: secret }),
        ...(secret !== undefined && basicOnly ? { tokenAuth: 'client_secret_basic' as const } : {}),
      },
      ...(askedForPwa
        ? {
            note: 'This server uses an app registered with its provider by hand, which sends you to a localhost address, so you will paste that address instead.',
          }
        : {}),
    };
  }

  // ── Finish ─────────────────────────────────────────────────────────────────────────────────────

  /**
   * Check the address the browser came back to, consume the flow, redeem the code, file the tokens.
   *
   * A malformed or mismatched address does NOT consume the flow, so a person who pasted the wrong thing
   * can paste again. A well-formed one consumes it BEFORE the code is redeemed: whatever the provider
   * then answers, that flow can finish nothing else.
   */
  async complete(flowId: string, request: McpOAuthCompleteRequest): Promise<McpOAuthCompletion> {
    this.prune();
    const flow = this.flows.get(flowId);
    if (flow === undefined)
      throw new McpOAuthRefusal(
        'mcp_auth_unknown_flow',
        'This sign-in has already finished or expired. Start a new one.',
      );
    const checked = checkCallback(request.callback, flow);
    if (checked.kind === 'refused') throw new McpOAuthRefusal('mcp_auth_callback', checked.reason);
    this.flows.delete(flowId);
    // The hosts discovery named stay reachable until the code is redeemed and the record (which now names them) is filed.
    try {
      return await this.redeem(flow, checked.code);
    } finally {
      this.deps.reach?.release(flowId);
    }
  }

  private async redeem(flow: McpOAuthPendingFlow, code: string): Promise<McpOAuthCompletion> {
    const names = mcpOAuthSecretNames(flow.component, flow.serverUrl);
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: flow.redirectUri,
      client_id: flow.clientId,
      code_verifier: flow.verifier,
      resource: flow.resource,
    });
    const answer = await this.tokenRequest(flow.component, flow, flow.tokenEndpoint, form);
    if (answer.kind === 'error') throw new McpOAuthRefusal('mcp_auth_exchange', tokenRefusal(answer.error));
    const now = this.deps.clock.now();
    const record: McpOAuthRecord = {
      serverUrl: flow.serverUrl,
      issuer: flow.issuer,
      redirectUri: flow.redirectUri,
      tokenEndpoint: flow.tokenEndpoint,
      ...(flow.revocationEndpoint === undefined ? {} : { revocationEndpoint: flow.revocationEndpoint }),
      clientId: flow.clientId,
      hasClientSecret: flow.hasClientSecret,
      ...clientAuthOf(flow),
      resource: flow.resource,
      ...((answer.scope ?? flow.scope) === undefined ? {} : { scope: answer.scope ?? flow.scope }),
      signedInAt: iso(now),
      generation: flow.flowId,
      ...(answer.expiresInSeconds === undefined ? {} : { expiresAt: iso(now + answer.expiresInSeconds * 1000) }),
      renewable: answer.refreshToken !== undefined,
    };
    await this.exclusive(async () => {
      const document = await this.deps.state.read();
      // A sign-in for the address the component USED to name leaves nothing behind.
      const previous = document.connections[flow.component];
      if (previous !== undefined && mcpServerAddress(previous.serverUrl) !== mcpServerAddress(flow.serverUrl)) {
        const old = mcpOAuthSecretNames(flow.component, previous.serverUrl);
        await this.deps.secrets.remove(old.access);
        await this.deps.internal.remove(old.refresh);
      }
      await this.deps.secrets.put(names.access, answer.accessToken);
      if (answer.refreshToken === undefined) await this.deps.internal.remove(names.refresh);
      else await this.deps.internal.put(names.refresh, answer.refreshToken);
      await this.deps.state.write({ ...document, connections: { ...document.connections, [flow.component]: record } });
      this.triggerSignIn(this.deps.onSignedIn, flow.component);
    });
    const held = new Set(
      [...(await this.deps.secrets.list()), ...(await this.deps.internal.list())].map(summary => summary.name),
    );
    // The server's own entry says where it is declared; the flow's address is the one this sign-in was made for.
    const listed = (await this.deps.servers.list()).find(server => server.component === flow.component);
    return {
      component: flow.component,
      connection: this.connectionOf(flow.component, record, held, {
        component: flow.component,
        ...listed,
        url: flow.serverUrl,
      }),
    };
  }

  /** Ends a sign-in nobody will finish. */
  cancel(flowId: string): McpOAuthFlowCancelled {
    return { flowId, cancelled: this.end(flowId) };
  }

  /**
   * How this client proves itself in one request to its provider (RFC 6749 §2.3.1). The secret, when it
   * has one, is read for this request only — from the internal store when registration returned it, from
   * the ordinary store when a person configured it — and sent the way the client was registered for: in
   * the form (`client_secret_post`), or as a Basic credential. Answers the headers to send.
   */
  private async authenticated(
    component: string,
    client: ClientIdentity,
    form: URLSearchParams,
  ): Promise<Readonly<Record<string, string>>> {
    if (!client.hasClientSecret) return FORM;
    const secret =
      client.clientSecretRef === undefined
        ? await this.deps.internal.value(clientSecretName(component, client.issuer, client.redirectUri))
        : (await this.deps.values.values()).get(client.clientSecretRef);
    if (secret === undefined) return FORM;
    if (client.tokenAuth === 'client_secret_basic')
      return { ...FORM, authorization: `Basic ${btoa(`${formEncoded(client.clientId)}:${formEncoded(secret)}`)}` };
    form.set('client_secret', secret);
    return FORM;
  }

  /** One POST to a token endpoint, authenticated as {@link authenticated} says. */
  private async tokenRequest(
    component: string,
    client: ClientIdentity,
    endpoint: string,
    form: URLSearchParams,
  ): Promise<ReturnType<typeof tokenAnswer>> {
    const headers = await this.authenticated(component, client, form);
    try {
      const response = await this.send({
        method: 'POST',
        url: endpoint,
        headers,
        body: form.toString(),
      });
      return tokenAnswer(response.status, response.text);
    } catch {
      return { kind: 'error', error: 'unreachable' };
    }
  }

  // ── Refresh, on use ────────────────────────────────────────────────────────────────────────────

  /**
   * Make current every access token among `names` that is about to expire, before a launch resolves
   * them. Called by the launch environment, never by a timer. Servers are refreshed in parallel, and a
   * server already being refreshed for another launch is waited on, not refreshed again.
   *
   * NEVER THROWS. A refresh that fails leaves the old token where it was and the launch goes ahead —
   * the harness then reports the one server as unauthorised, which is better than an agent that does
   * not start because one of its servers expired. A refresh the provider REJECTS marks the sign-in as
   * needing a new one, which is what the component then says.
   *
   * A renewable sign-in whose ACCESS token the store does not hold is due too, whatever its expiry says: a sign-in
   * carried to a new home brings its record and refresh token but never the access token (the clean-slate runbook's
   * step 2c), and its first launch is what renews it.
   */
  async refreshForLaunch(names: readonly SecretName[]): Promise<ReadonlySet<SecretName>> {
    const retryable = new Set<SecretName>();
    try {
      const wanted = new Set(names);
      const document = await this.deps.state.read();
      const held = new Set((await this.deps.secrets.list()).map(summary => summary.name));
      const due = Object.entries(document.connections)
        .filter(([component, record]) => wanted.has(mcpOAuthSecretNames(component, record.serverUrl).access))
        .filter(([component, record]) =>
          this.due(record, !held.has(mcpOAuthSecretNames(component, record.serverUrl).access)),
        )
        .map(([component]) => component);
      await Promise.all(
        due.map(async component => {
          if ((await this.refreshOnce(component)) === 'failed') {
            const current = (await this.deps.state.read()).connections[component];
            if (current !== undefined && current.needsSignIn !== true)
              retryable.add(mcpOAuthSecretNames(component, current.serverUrl).access);
          }
        }),
      );
    } catch {
      // A launch is never refused for this; see above.
      for (const name of names) retryable.add(name);
    }
    return retryable;
  }

  /**
   * Renew the sign-in that filed this ACCESS secret NOW, whatever its expiry says (a wrapper asks at 80% of its token's
   * life, long before {@link refreshForLaunch}'s one-minute margin, and after a 401). Single flight with every other
   * refresh of that sign-in. Never throws: a refresh that fails leaves the old token, and one the provider rejects marks
   * the sign-in as needing a new one, which {@link signInRequired} then says.
   */
  async renewAhead(name: SecretName): Promise<void> {
    try {
      const component = await this.componentOf(name);
      if (component !== undefined) await this.refreshOnce(component, true);
    } catch {
      // A wrapper is never refused for this; it asks again.
    }
  }

  /** When the access token filed under this name stops working (epoch milliseconds), when the provider said. Never throws. */
  async accessExpiry(name: SecretName): Promise<number | undefined> {
    try {
      const component = await this.componentOf(name);
      const expiresAt =
        component === undefined ? undefined : (await this.deps.state.read()).connections[component]?.expiresAt;
      const at = expiresAt === undefined ? Number.NaN : Date.parse(expiresAt);
      return Number.isNaN(at) ? undefined : at;
    } catch {
      return undefined;
    }
  }

  private async componentOf(name: SecretName): Promise<string | undefined> {
    return Object.entries((await this.deps.state.read()).connections).find(
      ([component, record]) => mcpOAuthSecretNames(component, record.serverUrl).access === name,
    )?.[0];
  }

  /**
   * The component (or project-server subject) whose sign-in filed this ACCESS secret and has been marked as needing a
   * new one: its refresh was rejected, so what the store holds can never be renewed. `undefined` for a sign-in that is
   * fine, for a name no sign-in filed, and for any fault: a caller treats "unknown" as "go ahead", as
   * {@link refreshForLaunch} does.
   */
  async signInRequired(name: SecretName): Promise<string | undefined> {
    try {
      return Object.entries((await this.deps.state.read()).connections).find(
        ([component, record]) =>
          record.needsSignIn === true && mcpOAuthSecretNames(component, record.serverUrl).access === name,
      )?.[0];
    } catch {
      return undefined;
    }
  }

  /** `missing`: the store holds no access token for it, so there is nothing to wait for the expiry of. */
  private due(record: McpOAuthRecord, missing = false): boolean {
    if (!record.renewable || record.needsSignIn === true) return false;
    if (missing) return true;
    if (record.expiresAt === undefined) return false;
    return Date.parse(record.expiresAt) - this.deps.clock.now() <= MCP_OAUTH_REFRESH_MARGIN_MS;
  }

  /** Single flight per component: concurrent launches share one refresh and spend the token once. */
  private async refreshOnce(component: string, force = false): Promise<McpOAuthRefreshOutcome> {
    const running = this.refreshing.get(component);
    if (running !== undefined) {
      const joined = await running;
      // A press of Refresh must not be answered by a launch's refresh that decided it was not due.
      if (!force || joined !== 'skipped') return joined;
      // Re-enter through the map: another press may have started its own refresh meanwhile, and this one joins it.
      return await this.refreshOnce(component, force);
    }
    const work = this.refresh(component, force)
      .catch((): McpOAuthRefreshOutcome => 'failed')
      .finally(() => this.refreshing.delete(component));
    this.refreshing.set(component, work);
    return await work;
  }

  private async refresh(component: string, force: boolean): Promise<McpOAuthRefreshOutcome> {
    // Re-read: an earlier launch may have refreshed it between the survey and now.
    const record = (await this.deps.state.read()).connections[component];
    if (record === undefined) return 'skipped';
    const names = mcpOAuthSecretNames(component, record.serverUrl);
    const missing = !(await this.deps.secrets.list()).some(summary => summary.name === names.access);
    // "Refresh" on the Sign-ins list renews now, due or not; a sign-in that cannot renew never gets here.
    if (!(force ? record.renewable && record.needsSignIn !== true : this.due(record, missing))) return 'skipped';
    // Defence in depth: the endpoint on disk is re-checked before a refresh token is sent to it.
    if (!endpointAllowed(record.tokenEndpoint, record.serverUrl))
      return await this.failedRenewal(component, record, 'endpoint changed', false);
    const refreshToken = await this.deps.internal.value(names.refresh);
    if (refreshToken === undefined) return await this.failedRenewal(component, record, 'no refresh token', false);
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: record.clientId,
      resource: record.resource,
    });
    const answer = await this.tokenRequest(component, record, record.tokenEndpoint, form);
    if (answer.kind === 'error')
      return await this.failedRenewal(component, record, renewReason(answer.error), answer.error === 'invalid_grant');
    const now = this.deps.clock.now();
    const filed = await this.exclusive(async () => {
      // The answer arrived up to a request timeout after the record was read. A sign-out — or a new
      // sign-in at another address — may have happened meanwhile, and filing these tokens then would
      // bring back a sign-in the person just ended, or stamp the old server's expiry on the new one. So
      // the record is checked FIRST, inside the serialised write, and nothing is filed unless it is
      // still this sign-in.
      const document = await this.deps.state.read();
      const current = document.connections[component];
      if (current === undefined || !this.sameSignIn(current, record)) return false;
      await this.deps.secrets.put(names.access, answer.accessToken);
      // RFC 6749 §6: a provider may rotate the refresh token; one that does not keeps the old one valid.
      if (answer.refreshToken !== undefined) await this.deps.internal.put(names.refresh, answer.refreshToken);
      const { expiresAt: _previous, lastRenewError: _failed, ...rest } = current;
      await this.deps.state.write({
        ...document,
        connections: {
          ...document.connections,
          [component]: {
            ...rest,
            ...(answer.expiresInSeconds === undefined ? {} : { expiresAt: iso(now + answer.expiresInSeconds * 1000) }),
            ...(answer.scope === undefined ? {} : { scope: answer.scope }),
          },
        },
      });
      return true;
    });
    if (filed) this.deps.onRefreshed?.(component);
    // Tokens nobody will file are tokens nobody should hold: ask the provider to drop them.
    if (!filed)
      await this.revokeToken(
        component,
        record,
        answer.refreshToken ?? answer.accessToken,
        answer.refreshToken === undefined ? 'access_token' : 'refresh_token',
      );
    return filed ? 'renewed' : 'skipped';
  }

  private async failedRenewal(
    component: string,
    record: McpOAuthRecord,
    reason: string,
    needsSignIn: boolean,
  ): Promise<'failed'> {
    await this.noteRenewFailure(component, record, reason, needsSignIn);
    return 'failed';
  }

  /** Keep why a renewal failed beside the sign-in; one the provider rejected can only be replaced by a new sign-in. */
  private async noteRenewFailure(
    component: string,
    record: McpOAuthRecord,
    reason: string,
    needsSignIn: boolean,
  ): Promise<void> {
    await this.exclusive(async () => {
      const document = await this.deps.state.read();
      const current = document.connections[component];
      if (current === undefined || !this.sameSignIn(current, record)) return;
      const next = {
        ...current,
        lastRenewError: reason,
        ...(needsSignIn ? { renewable: false, needsSignIn: true } : {}),
      };
      await this.deps.state.write({
        ...document,
        connections: {
          ...document.connections,
          [component]: next,
        },
      });
      if (needsSignIn) this.triggerSignIn(this.deps.onNeedsSignIn, component);
    });
  }

  private sameSignIn(left: McpOAuthRecord, right: McpOAuthRecord): boolean {
    return (
      left.generation === right.generation &&
      left.signedInAt === right.signedInAt &&
      mcpServerAddress(left.serverUrl) === mcpServerAddress(right.serverUrl)
    );
  }

  /** Signals carry no state and never hold the write lane or launch open. */
  private triggerSignIn(callback: McpOAuthServiceDeps['onSignedIn'], component: string): void {
    try {
      void Promise.resolve(callback?.(component)).catch(() => undefined);
    } catch {
      // The next boot or periodic reconciliation reads the durable sign-in state again.
    }
  }

  /** The current needs of servers a profile binds. A recoverable missing access token is never a sign-in request. */
  async signInNeeds(
    bound: ReadonlySet<string>,
    unproven?: (component: string) => boolean,
  ): Promise<readonly SignInNeed[]> {
    const [servers, document, stored, internal] = await Promise.all([
      this.deps.servers.list(),
      this.deps.state.read(),
      this.deps.secrets.list(),
      this.deps.internal.list(),
    ]);
    const held = new Set([...stored, ...internal].map(secret => secret.name));
    return servers.flatMap(server => {
      const proven = bound.has(server.component);
      if (!(proven || unproven?.(server.component) === true) || server.auth !== 'oauth' || server.url === undefined)
        return [];
      const names = mcpOAuthSecretNames(server.component, server.url);
      const saved = document.connections[server.component];
      const record =
        saved !== undefined && mcpServerAddress(saved.serverUrl) === mcpServerAddress(server.url) ? saved : undefined;
      // Repository addresses are optional sign-in targets: their mere declaration is no evidence they require OAuth.
      if (server.optional === true && record === undefined) return [];
      const refused = record?.needsSignIn === true;
      const renewable = record?.renewable === true && held.has(names.refresh);
      if (!refused && (held.has(names.access) || renewable)) return [];
      return [
        {
          server: server.component,
          generation: JSON.stringify([
            mcpServerAddress(server.url),
            record?.generation ?? record?.signedInAt ?? document.generations?.[server.component] ?? 'unsigned',
          ]),
          reason: refused ? ('refused' as const) : ('no-token' as const),
          ...(proven ? {} : { unproven: true as const }),
        },
      ];
    });
  }

  /**
   * "Refresh" on the Sign-ins list: renew one sign-in now, with no browser, and answer where it stands. A renewal that
   * FAILS is an answer (the connection says why in `lastRenewError`, and `outcome` says what happened: renewed, failed,
   * or skipped when the sign-in ended meanwhile); a sign-in that cannot renew at all is a refusal.
   */
  async refreshNow(component: string): Promise<McpOAuthRefreshed> {
    const before = await this.connectionNamed(component);
    if (!before.renewable)
      throw new McpOAuthRefusal(
        'mcp_auth_cannot_refresh',
        before.state === 'needs-sign-in'
          ? `“${component}” has to be signed in again first: there is nothing to renew.`
          : `“${component}” gave no way to renew its sign-in, so only signing in again helps.`,
      );
    const outcome = await this.refreshOnce(component, true);
    return { component, outcome, connection: await this.connectionNamed(component) };
  }

  private async connectionNamed(component: string): Promise<McpOAuthConnection> {
    const found = (await this.connections()).find(entry => entry.component === component);
    if (found === undefined)
      throw new McpOAuthRefusal(
        'mcp_auth_unknown_component',
        (await this.deps.servers.missing?.(component)) ?? `There is no MCP server named “${component}” here.`,
      );
    return found;
  }

  // ── Sign out ───────────────────────────────────────────────────────────────────────────────────

  /**
   * Revoke the refresh token at the provider when it says how (RFC 7009), then delete every secret and
   * record this component's sign-in left. The revocation is best effort: a sign-out whose provider is
   * unreachable still deletes everything here, and says it could not confirm the revocation.
   */
  async signOut(component: string): Promise<McpOAuthSignedOut> {
    const document = await this.deps.state.read();
    const record = document.connections[component];
    const revoked = record === undefined ? false : await this.revoke(component, record);
    return await this.exclusive(async () => {
      const current = await this.deps.state.read();
      const removals: Promise<boolean>[] = [];
      const signedIn = current.connections[component];
      if (signedIn !== undefined) {
        const names = mcpOAuthSecretNames(component, signedIn.serverUrl);
        removals.push(this.deps.secrets.remove(names.access), this.deps.internal.remove(names.refresh));
      }
      for (const entry of current.registrations[component] ?? [])
        if (entry.hasClientSecret)
          removals.push(this.deps.internal.remove(clientSecretName(component, entry.issuer, entry.redirectUri)));
      const removed = (await Promise.all(removals)).some(Boolean);
      const { [component]: _connection, ...connections } = current.connections;
      const { [component]: _registrations, ...registrations } = current.registrations;
      const generation = signedIn?.generation ?? signedIn?.signedInAt;
      await this.deps.state.write({
        ...current,
        connections,
        registrations,
        ...(generation === undefined ? {} : { generations: { ...current.generations, [component]: generation } }),
      });
      return { component, removed: removed || record !== undefined, revoked };
    });
  }

  private async revoke(component: string, record: McpOAuthRecord): Promise<boolean> {
    try {
      const names = mcpOAuthSecretNames(component, record.serverUrl);
      const refresh = await this.deps.internal.value(names.refresh);
      const token = refresh ?? (await this.deps.values.values()).get(names.access);
      if (token === undefined) return false;
      return await this.revokeToken(component, record, token, refresh === undefined ? 'access_token' : 'refresh_token');
    } catch {
      return false;
    }
  }

  /** RFC 7009, best effort: whether the provider confirmed it. Never throws. */
  private async revokeToken(
    component: string,
    record: McpOAuthRecord,
    token: string,
    hint: 'access_token' | 'refresh_token',
  ): Promise<boolean> {
    if (record.revocationEndpoint === undefined || !endpointAllowed(record.revocationEndpoint, record.serverUrl))
      return false;
    try {
      const form = new URLSearchParams({ token, token_type_hint: hint, client_id: record.clientId });
      const headers = await this.authenticated(component, record, form);
      const response = await this.send({
        method: 'POST',
        url: record.revocationEndpoint,
        headers,
        body: form.toString(),
      });
      return response.status === 200;
    } catch {
      return false;
    }
  }

  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return await run;
  }
}

/** The state document for a daemon that has never signed in to anything. */
export const EMPTY_MCP_OAUTH_STATE: McpOAuthStateDocument = { format: 1, registrations: {}, connections: {} };
