/**
 * MCP's wire, through the one generated client this half is given (§9.6): every call is `client.call(routeKey, init)` and
 * every answer is parsed with the contract's own schema, so a body this half cannot read fails at the call rather than as
 * a blank row. No code here holds a base URL, a token or a fetch.
 *
 * NOTHING HERE HOLDS A TOKEN (docs/mcp-oauth.md). One value comes out that a person acts on — the provider's authorization
 * link — and exactly one goes in that matters: the address the provider sent the browser back to, which carries an
 * authorization code the daemon redeems with a verifier only it holds. It travels in a request BODY, is answered with
 * nothing that repeats it, and the caller drops it before the promise settles. The contract has no field that could carry
 * a token either way.
 */
import {
  FerretSummarySchema,
  type RestartResult,
  type RestartWhen,
  RestartRequestSchema,
  RestartResultSchema,
} from '@ferretry/core-ferrets/contract';
import type { ReadPress } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import {
  type McpApprovePreview,
  McpApprovePreviewRequestSchema,
  McpApprovePreviewSchema,
  McpApproveRequestSchema,
  type RepoFilesApproved,
  RepoFilesApprovedSchema,
  RepoFilesApproveRequestSchema,
  type RepoFilesRead,
  RepoFilesReadSchema,
  type McpApproved,
  McpApprovedSchema,
  McpCheckRequestSchema,
  type McpCheckResult,
  McpCheckResultSchema,
  type McpInventory,
  McpInventorySchema,
  type McpOAuthCompletion,
  McpOAuthCompleteRequestSchema,
  McpOAuthCompletionSchema,
  McpOAuthRefreshedSchema,
  type McpOAuthRefreshed,
  type McpOAuthConnectionList,
  McpOAuthConnectionListSchema,
  type McpOAuthFlow,
  type McpOAuthFlowCancelled,
  McpOAuthFlowCancelledSchema,
  McpOAuthFlowSchema,
  type McpOAuthSignedOut,
  McpOAuthSignedOutSchema,
  type McpOAuthStartRequest,
  McpOAuthStartRequestSchema,
  McpSwitchRequestSchema,
  type McpSwitched,
  McpSwitchedSchema,
  type McpTrustChanged,
  McpTrustChangedSchema,
  type McpTrustList,
  McpTrustListSchema,
  McpTrustNarrowRequestSchema,
  McpTrustRevokeRequestSchema,
  type McpTrustScope,
  type SessionMcpAdded,
  SessionMcpAddedSchema,
  type SessionMcpMachineAdded,
  SessionMcpMachineAddedSchema,
  type SessionMcpMachinePreview,
  SessionMcpMachinePreviewSchema,
  type SessionMcpAddRequest,
  SessionMcpAddRequestSchema,
  type SessionMcpListing,
  SessionMcpListingSchema,
  type SessionMcpPreview,
  SessionMcpPreviewSchema,
  type SessionMcpPreviewRequest,
  SessionMcpPreviewRequestSchema,
  type SessionMcpScope,
} from '../../contract/index.ts';
import {
  type McpStoredList,
  McpStoredListSchema,
  type McpStoredUsed,
  McpStoredUsedSchema,
  type McpStoredUseRequest,
  McpStoredUseRequestSchema,
} from '../../contract/stored.ts';

/** The slice of the per-daemon client this half uses; a test hands a scripted one. */
export type McpClient = Pick<PluginClient, 'call'>;

const FERRET_SERVERS_ROUTE = 'GET /v1/ferrets/:ferretId/mcp/servers' as const;
const MACHINE_SERVERS_ROUTE = 'GET /v1/mcp' as const;
const CHECK_ROUTE = 'POST /v1/mcp/check' as const;
const SIGN_INS_ROUTE = 'GET /v1/mcp/auth' as const;
const START_ROUTE = 'POST /v1/mcp/auth/:component' as const;
const SIGN_OUT_ROUTE = 'DELETE /v1/mcp/auth/:component' as const;
const REFRESH_ROUTE = 'POST /v1/mcp/auth/:component/refresh' as const;
const FINISH_ROUTE = 'POST /v1/mcp/auth/flows/:flowId' as const;
const CANCEL_ROUTE = 'DELETE /v1/mcp/auth/flows/:flowId' as const;

/** Every MCP server one ferret sees, from every scope. */
export const readFerretMcpServers = async (
  client: McpClient,
  ferretId: string,
  press: ReadPress = {},
): Promise<McpInventory> =>
  McpInventorySchema.parse(await client.call(FERRET_SERVERS_ROUTE, { params: { ferretId }, ...press }));

/** Every MCP server on the machine, once each, with every runtime that sees it. */
export const readMachineMcpServers = async (client: McpClient, press: ReadPress = {}): Promise<McpInventory> =>
  McpInventorySchema.parse(await client.call(MACHINE_SERVERS_ROUTE, press));

/**
 * Connects to one server from a listing and lists its tools. With `ferretId`, as that ferret reaches it. A server that
 * does not connect is an ANSWER (`outcome`), not a thrown error: only a refused or broken request throws.
 */
export const checkMcpServer = async (client: McpClient, id: string, ferretId?: string): Promise<McpCheckResult> =>
  McpCheckResultSchema.parse(
    await client.call(CHECK_ROUTE, {
      // The contract keeps today's field name; it holds a ferret id.
      body: McpCheckRequestSchema.parse({ id, ...(ferretId === undefined ? {} : { sessionId: ferretId }) }),
    }),
  );

/** What approving one project server would let run (nothing is written), with the digest the approval must carry back. */
export const previewMcpApproval = async (client: McpClient, ferretId: string, id: string): Promise<McpApprovePreview> =>
  McpApprovePreviewSchema.parse(
    await client.call('POST /v1/ferrets/:ferretId/mcp/servers/approve/preview', {
      params: { ferretId },
      body: McpApprovePreviewRequestSchema.parse({ id }),
    }),
  );

/**
 * Approves that ONE server, only while it still reads as the preview showed, into the scope the person chose (none chosen:
 * the scope that already covers this repository) and with the approved digest riding to its other branches and worktrees or not.
 */
export const approveMcpServer = async (
  client: McpClient,
  ferretId: string,
  id: string,
  digest: string,
  choice: { readonly scope?: McpTrustScope; readonly rides?: boolean } = {},
): Promise<McpApproved> =>
  McpApprovedSchema.parse(
    await client.call('POST /v1/ferrets/:ferretId/mcp/servers/approve', {
      params: { ferretId },
      body: McpApproveRequestSchema.parse({ id, digest, ...choice }),
    }),
  );

/** Every approval on this machine, by scope: the repositories, branches and organizations the person trusts. */
export const readMcpTrust = async (client: McpClient): Promise<McpTrustList> =>
  McpTrustListSchema.parse(await client.call('GET /v1/mcp/trust'));

/** Takes one approval back: what it covered asks again. */
export const revokeMcpTrust = async (client: McpClient, id: string): Promise<McpTrustChanged> =>
  McpTrustChangedSchema.parse(
    await client.call('POST /v1/mcp/trust/revoke', { body: McpTrustRevokeRequestSchema.parse({ id }) }),
  );

/** Narrows one approval (never widens it). */
export const narrowMcpTrust = async (
  client: McpClient,
  id: string,
  to: 'repo' | 'branch' | 'exact',
): Promise<McpTrustChanged> =>
  McpTrustChangedSchema.parse(
    await client.call('POST /v1/mcp/trust/narrow', { body: McpTrustNarrowRequestSchema.parse({ id, to }) }),
  );

/** Switches one catalog row on or off for one ferret or its whole project (`null` clears the switch). */
export const switchMcpServer = async (
  client: McpClient,
  ferretId: string,
  id: string,
  scope: 'ferret' | 'project',
  on: boolean | null,
): Promise<McpSwitched> =>
  McpSwitchedSchema.parse(
    await client.call('POST /v1/ferrets/:ferretId/mcp/servers/switch', {
      params: { ferretId },
      body: McpSwitchRequestSchema.parse({ id, scope, on }),
    }),
  );

/** Where every `auth: oauth` server on this machine stands. */
export const readMcpSignIns = async (client: McpClient, press: ReadPress = {}): Promise<McpOAuthConnectionList> =>
  McpOAuthConnectionListSchema.parse(await client.call(SIGN_INS_ROUTE, press));

/**
 * Starts signing one MCP server in. `redirectUri` is this app's own callback page; leaving it out asks the daemon for the
 * paste way, where the provider sends the browser to a loopback page that fails to load.
 */
export const startMcpSignIn = async (
  client: McpClient,
  component: string,
  request: McpOAuthStartRequest,
): Promise<McpOAuthFlow> =>
  McpOAuthFlowSchema.parse(
    await client.call(START_ROUTE, { params: { component }, body: McpOAuthStartRequestSchema.parse(request) }),
  );

/**
 * Hands the daemon the address the provider sent the browser back to. WRITE-ONLY AND SINGLE-USE: it holds an
 * authorization code, so it goes in a body, and a refusal comes back as a sentence about the KIND of thing sent.
 */
export const finishMcpSignIn = async (
  client: McpClient,
  flowId: string,
  callback: string,
): Promise<McpOAuthCompletion> =>
  McpOAuthCompletionSchema.parse(
    await client.call(FINISH_ROUTE, { params: { flowId }, body: McpOAuthCompleteRequestSchema.parse({ callback }) }),
  );

/** Ends one sign-in that has not finished. `cancelled: false` means there was nothing left to end. */
export const cancelMcpSignIn = async (client: McpClient, flowId: string): Promise<McpOAuthFlowCancelled> =>
  McpOAuthFlowCancelledSchema.parse(await client.call(CANCEL_ROUTE, { params: { flowId } }));

/** Renews one sign-in now, with no browser; `outcome` says what happened, and a failed renewal comes back as the connection saying why. */
export const refreshMcpSignIn = async (client: McpClient, component: string): Promise<McpOAuthRefreshed> =>
  McpOAuthRefreshedSchema.parse(await client.call(REFRESH_ROUTE, { params: { component } }));

/** Deletes one server's stored tokens, asking the provider to revoke them when it can. */
export const signOutMcp = async (client: McpClient, component: string): Promise<McpOAuthSignedOut> =>
  McpOAuthSignedOutSchema.parse(await client.call(SIGN_OUT_ROUTE, { params: { component } }));

const LISTING_ROUTE = 'GET /v1/ferrets/:ferretId/mcp' as const;
const PREVIEW_ROUTES = {
  project: 'POST /v1/ferrets/:ferretId/mcp/project/preview',
  login: 'POST /v1/ferrets/:ferretId/mcp/login/preview',
} as const;
/** The two writes "Add…" can send: what this device may do with them is the panel's authority to offer it. */
export const ADD_ROUTES = {
  project: 'POST /v1/ferrets/:ferretId/mcp/project',
  login: 'POST /v1/ferrets/:ferretId/mcp/login',
} as const;
const RESTART_ROUTE = 'POST /v1/restarts' as const;

/** Whether a project file can be written for this ferret at all, and what it holds now. */
export const readFerretMcpListing = async (
  client: McpClient,
  ferretId: string,
  signal?: AbortSignal,
): Promise<SessionMcpListing> =>
  SessionMcpListingSchema.parse(
    await client.call(LISTING_ROUTE, { params: { ferretId }, ...(signal === undefined ? {} : { signal }) }),
  );

/** What adding this server would change, in the given scope. Writes nothing. */
export const previewFerretMcp = async (
  client: McpClient,
  ferretId: string,
  scope: SessionMcpScope,
  request: SessionMcpPreviewRequest,
): Promise<SessionMcpPreview> =>
  SessionMcpPreviewSchema.parse(
    await client.call(PREVIEW_ROUTES[scope], {
      params: { ferretId },
      body: SessionMcpPreviewRequestSchema.parse(request),
    }),
  );

/** Adds the server. A project add carries the previewed etag, so a file that changed meanwhile is refused. */
export const addFerretMcp = async (
  client: McpClient,
  ferretId: string,
  scope: SessionMcpScope,
  request: SessionMcpAddRequest,
): Promise<SessionMcpAdded> =>
  SessionMcpAddedSchema.parse(
    await client.call(ADD_ROUTES[scope], { params: { ferretId }, body: SessionMcpAddRequestSchema.parse(request) }),
  );

/** What adding this server for EVERY ferret would do, and whether its address asks for a sign-in. Writes nothing. */
export const previewMachineMcp = async (
  client: McpClient,
  request: SessionMcpPreviewRequest,
): Promise<SessionMcpMachinePreview> =>
  SessionMcpMachinePreviewSchema.parse(
    await client.call('POST /v1/mcp/servers/preview', { body: SessionMcpPreviewRequestSchema.parse(request) }),
  );

/** Adds the server for every ferret: no ferret and no profile in the request, and no project file is touched. */
export const addMachineMcp = async (
  client: McpClient,
  request: SessionMcpPreviewRequest,
): Promise<SessionMcpMachineAdded> =>
  SessionMcpMachineAddedSchema.parse(
    await client.call('POST /v1/mcp/servers', { body: SessionMcpPreviewRequestSchema.parse(request) }),
  );

/**
 * Restarts these ferrets' CLIs with their conversations: `when: 'now'` restarts a busy one at once (its turn is
 * interrupted), `'idle'` leaves it waiting for its next idle moment. The answer is Ferrets' own `RestartResult`: a 200 can
 * mean restarted, queued, skipped or failed, so the caller reads which, per ferret.
 */
export const restartFerrets = async (
  client: McpClient,
  ids: readonly string[],
  when: RestartWhen,
): Promise<RestartResult> =>
  RestartResultSchema.parse(
    await client.call(RESTART_ROUTE, {
      body: RestartRequestSchema.parse({ scope: 'ids', ids, when }),
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    }),
  );

const FERRET_ROUTE = 'GET /v1/ferrets/:ferretId' as const;
const FERRETS_ROUTE = 'GET /v1/ferrets' as const;

/**
 * What MCP reads of a ferret: who it is, the runtime it runs as (the login a login-scope add writes to) and whether it
 * is alive. The fields are Ferrets' own (`FerretSummarySchema`); the rest of the summary is not MCP's to depend on.
 */
const FerretRowSchema = z.looseObject(
  FerretSummarySchema.pick({ id: true, name: true, runtime: true, state: true }).shape,
);
export type FerretRow = z.infer<typeof FerretRowSchema>;

/** One ferret, from Ferrets' own route. */
export const readFerret = async (client: McpClient, ferretId: string): Promise<FerretRow> =>
  FerretRowSchema.parse(await client.call(FERRET_ROUTE, { params: { ferretId } }));

/** Every ferret on this machine, from Ferrets' own route. */
export const readFerrets = async (client: McpClient): Promise<readonly FerretRow[]> =>
  z.array(FerretRowSchema).parse(await client.call(FERRETS_ROUTE));

/** What this ferret's repository harness files would run, and where their approval stands (docs/repo-trust.md). */
export const readRepoFiles = async (
  client: McpClient,
  ferretId: string,
  press: ReadPress = {},
): Promise<RepoFilesRead> =>
  RepoFilesReadSchema.parse(
    await client.call('GET /v1/ferrets/:ferretId/mcp/repo-files', { params: { ferretId }, ...press }),
  );

/** Approves exactly the digest the person saw, for the repository; ferrets refused for these files start again. */
export const approveRepoFiles = async (
  client: McpClient,
  ferretId: string,
  digest: string,
): Promise<RepoFilesApproved> =>
  RepoFilesApprovedSchema.parse(
    await client.call('POST /v1/ferrets/:ferretId/mcp/repo-files/approve', {
      params: { ferretId },
      body: RepoFilesApproveRequestSchema.parse({ digest }),
    }),
  );

/** Every server stored on this machine, on or not. */
export const readStoredMcpServers = async (client: McpClient, press: ReadPress = {}): Promise<McpStoredList> =>
  McpStoredListSchema.parse(await client.call('GET /v1/mcp/stored', press));

/** Says who gets one stored server; the etag is of the server as the person saw it. */
export const setStoredMcpServer = async (
  client: McpClient,
  name: string,
  request: McpStoredUseRequest,
): Promise<McpStoredUsed> =>
  McpStoredUsedSchema.parse(
    await client.call('POST /v1/mcp/stored/:name/use', {
      params: { name },
      body: McpStoredUseRequestSchema.parse(request),
    }),
  );
