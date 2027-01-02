import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type PlainApiResponse,
  queryValue,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { TERMINAL_QUERY } from '@ferretry/core-ferrets/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import {
  McpApprovePreviewRequestSchema,
  RepoFilesApproveRequestSchema,
  RepoFilesApprovedSchema,
  RepoFilesReadSchema,
  type RepoFilesApproveRequest,
  type RepoFilesApproved,
  type RepoFilesRead,
  McpApprovePreviewSchema,
  McpApproveRequestSchema,
  McpApprovedSchema,
  type McpApprovePreview,
  type McpApproveRequest,
  type McpApproved,
  McpCheckRequestSchema,
  McpOAuthCompleteRequestSchema,
  McpOAuthCompletionSchema,
  McpOAuthRefreshedSchema,
  McpOAuthConnectionListSchema,
  McpOAuthFlowCancelledSchema,
  McpOAuthFlowSchema,
  McpOAuthSignedOutSchema,
  McpOAuthStartRequestSchema,
  McpSwitchRequestSchema,
  McpSwitchedSchema,
  McpTrustChangedSchema,
  McpTrustListSchema,
  McpTrustNarrowRequestSchema,
  McpTrustRevokeRequestSchema,
  type McpTrustChanged,
  type McpTrustList,
  type McpTrustNarrowRequest,
  type McpSwitchRequest,
  type McpSwitched,
  type McpCheckResult,
  type McpInventory,
  type McpOAuthCompletion,
  type McpOAuthRefreshed,
  type McpOAuthConnection,
  type McpOAuthFlow,
  type McpOAuthFlowCancelled,
  type McpOAuthSignedOut,
  type McpOAuthStartRequest,
  type McpOAuthCompleteRequest,
  type SessionMcpAdded,
  type SessionMcpMachineAdded,
  type SessionMcpMachinePreview,
  type SessionMcpAddRequest,
  SessionMcpAddRequestSchema,
  type SessionMcpListing,
  type SessionMcpPreview,
  type SessionMcpPreviewRequest,
  SessionMcpPreviewRequestSchema,
} from '../contract/index.ts';
import { parseBody, parseOptionalBody } from './lib/body.ts';
import { McpInventoryRefusal } from './lib/inventory/service.ts';
import { McpOAuthRefusal } from './lib/oauth/service.ts';
import { SessionMcpRefusal } from './lib/session/service.ts';

/** The inventory and the check (today's `mcp-inventory.ts`). */
export interface McpInventorySubsystem {
  machine(): Promise<McpInventory>;
  ferret(ferretId: string): Promise<McpInventory>;
  /** @param asker the ferret that asked, `undefined` for a person; `terminal` the one it was typed in, where no ferret is known. */
  check(id: string, ferretId?: string, asker?: string, terminal?: string): Promise<McpCheckResult>;
  /** What approving one project server would let run, and the approval itself (owner !A676). */
  approvePreview(ferretId: string, id: string): Promise<McpApprovePreview>;
  approve(ferretId: string, request: McpApproveRequest): Promise<McpApproved>;
  /** What the person approved, and taking it back or narrowing it (docs/mcp-scopes.md › Trust scopes). */
  trust(): Promise<McpTrustList>;
  revokeTrust(id: string): Promise<McpTrustChanged>;
  narrowTrust(request: McpTrustNarrowRequest): Promise<McpTrustChanged>;
  /** One row's on/off switch, for one ferret or its whole project (REG-W1). */
  switchRow(ferretId: string, request: McpSwitchRequest): Promise<McpSwitched>;
}

/** What a ferret's repository harness files would run, and approving exactly that (docs/repo-trust.md). */
export interface RepoFilesSubsystem {
  read(ferretId: string): Promise<RepoFilesRead>;
  approve(ferretId: string, request: RepoFilesApproveRequest): Promise<RepoFilesApproved>;
}

/** The five sign-in acts (today's `mcp-oauth.ts`). */
export interface McpOAuthSubsystem {
  connections(): Promise<readonly McpOAuthConnection[]>;
  start(component: string, request: McpOAuthStartRequest): Promise<McpOAuthFlow>;
  complete(flowId: string, request: McpOAuthCompleteRequest): Promise<McpOAuthCompletion>;
  cancel(flowId: string): Promise<McpOAuthFlowCancelled>;
  signOut(component: string): Promise<McpOAuthSignedOut>;
  /** Renew one sign-in now, with no browser. */
  refresh(component: string): Promise<McpOAuthRefreshed>;
}

/** Adding a server for one ferret (today's `session-mcp.ts`). */
export interface SessionMcpSubsystem {
  list(ferretId: string): Promise<SessionMcpListing>;
  previewProject(ferretId: string, request: SessionMcpPreviewRequest): Promise<SessionMcpPreview>;
  addProject(ferretId: string, request: SessionMcpAddRequest): Promise<SessionMcpAdded>;
  previewLogin(ferretId: string, request: SessionMcpPreviewRequest): Promise<SessionMcpPreview>;
  addLogin(ferretId: string, request: SessionMcpPreviewRequest, governance?: unknown): Promise<SessionMcpAdded>;
  previewMachine(request: SessionMcpPreviewRequest): Promise<SessionMcpMachinePreview>;
  addMachine(request: SessionMcpPreviewRequest): Promise<SessionMcpMachineAdded>;
}

function ferretId(call: CallContext): string {
  const decoded = decodeParameter(call.params.get('ferretId') ?? '');
  if (decoded === undefined || decoded === '')
    throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_ferret_id');
  return decoded;
}

function parameter(call: CallContext, name: string, what: string): string {
  const value = decodeParameter(call.params.get(name) ?? '') ?? '';
  if (value === '') throw new ApiError(400, `the ${what} in the path is not usable`, 'bad_request');
  return value;
}

/** Restates every refusal in the HTTP vocabulary. */
function refuse(error: unknown): never {
  if (error instanceof McpInventoryRefusal) throw new ApiError(error.status, error.message, error.code);
  if (error instanceof SessionMcpRefusal) throw new ApiError(error.status, error.message, error.code);
  if (error instanceof McpOAuthRefusal) {
    const missing = error.code === 'mcp_auth_unknown_component' || error.code === 'mcp_auth_unknown_flow';
    throw new ApiError(missing ? 404 : 409, error.message, error.code);
  }
  throw error;
}

async function answer(work: () => Promise<unknown>): Promise<PlainApiResponse> {
  return jsonResponse(await work().catch(refuse));
}

export function inventoryRoutes(subsystem: McpInventorySubsystem): {
  readonly 'GET /v1/mcp': RouteHandler;
  readonly 'POST /v1/mcp/check': RouteHandler;
  readonly 'GET /v1/ferrets/:ferretId/mcp/servers': RouteHandler;
  readonly 'POST /v1/ferrets/:ferretId/mcp/servers/approve/preview': RouteHandler;
  readonly 'POST /v1/ferrets/:ferretId/mcp/servers/approve': RouteHandler;
  readonly 'POST /v1/ferrets/:ferretId/mcp/servers/switch': RouteHandler;
  readonly 'GET /v1/mcp/trust': RouteHandler;
  readonly 'POST /v1/mcp/trust/revoke': RouteHandler;
  readonly 'POST /v1/mcp/trust/narrow': RouteHandler;
} {
  return {
    'GET /v1/mcp/trust': async () => await answer(async () => McpTrustListSchema.parse(await subsystem.trust())),
    'POST /v1/mcp/trust/revoke': async call => {
      const request = await parseBody(call.request, McpTrustRevokeRequestSchema);
      return await answer(async () => McpTrustChangedSchema.parse(await subsystem.revokeTrust(request.id)));
    },
    'POST /v1/mcp/trust/narrow': async call => {
      const request = await parseBody(call.request, McpTrustNarrowRequestSchema);
      return await answer(async () => McpTrustChangedSchema.parse(await subsystem.narrowTrust(request)));
    },
    'POST /v1/ferrets/:ferretId/mcp/servers/switch': async call => {
      const id = ferretId(call);
      const request = await parseBody(call.request, McpSwitchRequestSchema);
      return await answer(async () => McpSwitchedSchema.parse(await subsystem.switchRow(id, request)));
    },
    'POST /v1/ferrets/:ferretId/mcp/servers/approve/preview': async call => {
      const id = ferretId(call);
      const request = await parseBody(call.request, McpApprovePreviewRequestSchema);
      return await answer(async () => McpApprovePreviewSchema.parse(await subsystem.approvePreview(id, request.id)));
    },
    'POST /v1/ferrets/:ferretId/mcp/servers/approve': async call => {
      const id = ferretId(call);
      const request = await parseBody(call.request, McpApproveRequestSchema);
      return await answer(async () => McpApprovedSchema.parse(await subsystem.approve(id, request)));
    },
    'GET /v1/mcp': async () => await answer(() => subsystem.machine()),
    'POST /v1/mcp/check': async call => {
      const request = await parseBody(call.request, McpCheckRequestSchema);
      const terminal = queryValue(call.request, TERMINAL_QUERY);
      return await answer(() => subsystem.check(request.id, request.sessionId, ferretOf(call), terminal));
    },
    'GET /v1/ferrets/:ferretId/mcp/servers': async call => {
      const id = ferretId(call);
      return await answer(() => subsystem.ferret(id));
    },
  };
}

export function repoFilesRoutes(subsystem: RepoFilesSubsystem): {
  readonly 'GET /v1/ferrets/:ferretId/mcp/repo-files': RouteHandler;
  readonly 'POST /v1/ferrets/:ferretId/mcp/repo-files/approve': RouteHandler;
} {
  return {
    'GET /v1/ferrets/:ferretId/mcp/repo-files': async call => {
      const id = ferretId(call);
      return await answer(async () => RepoFilesReadSchema.parse(await subsystem.read(id)));
    },
    'POST /v1/ferrets/:ferretId/mcp/repo-files/approve': async call => {
      const id = ferretId(call);
      const request = await parseBody(call.request, RepoFilesApproveRequestSchema);
      return await answer(async () => RepoFilesApprovedSchema.parse(await subsystem.approve(id, request)));
    },
  };
}

export function oauthRoutes(subsystem: McpOAuthSubsystem): {
  readonly 'GET /v1/mcp/auth': RouteHandler;
  readonly 'POST /v1/mcp/auth/:component': RouteHandler;
  readonly 'DELETE /v1/mcp/auth/:component': RouteHandler;
  readonly 'POST /v1/mcp/auth/:component/refresh': RouteHandler;
  readonly 'POST /v1/mcp/auth/flows/:flowId': RouteHandler;
  readonly 'DELETE /v1/mcp/auth/flows/:flowId': RouteHandler;
} {
  return {
    'GET /v1/mcp/auth': async () =>
      await answer(async () => McpOAuthConnectionListSchema.parse({ connections: await subsystem.connections() })),
    'POST /v1/mcp/auth/:component': async call => {
      const component = parameter(call, 'component', 'server name');
      const request = await parseOptionalBody(call.request, McpOAuthStartRequestSchema);
      return await answer(async () => McpOAuthFlowSchema.parse(await subsystem.start(component, request)));
    },
    'DELETE /v1/mcp/auth/:component': async call => {
      const component = parameter(call, 'component', 'server name');
      return await answer(async () => McpOAuthSignedOutSchema.parse(await subsystem.signOut(component)));
    },
    'POST /v1/mcp/auth/:component/refresh': async call => {
      const component = parameter(call, 'component', 'server name');
      return await answer(async () => McpOAuthRefreshedSchema.parse(await subsystem.refresh(component)));
    },
    'POST /v1/mcp/auth/flows/:flowId': async call => {
      const flow = parameter(call, 'flowId', 'sign-in id');
      const request = await parseBody(call.request, McpOAuthCompleteRequestSchema);
      return await answer(async () => McpOAuthCompletionSchema.parse(await subsystem.complete(flow, request)));
    },
    'DELETE /v1/mcp/auth/flows/:flowId': async call => {
      const flow = parameter(call, 'flowId', 'sign-in id');
      return await answer(async () => McpOAuthFlowCancelledSchema.parse(await subsystem.cancel(flow)));
    },
  };
}

export function sessionRoutes(subsystem: SessionMcpSubsystem): {
  readonly 'POST /v1/ferrets/:ferretId/mcp/project/preview': RouteHandler;
  readonly 'POST /v1/ferrets/:ferretId/mcp/login/preview': RouteHandler;
  readonly 'POST /v1/ferrets/:ferretId/mcp/project': RouteHandler;
  readonly 'POST /v1/ferrets/:ferretId/mcp/login': RouteHandler;
  readonly 'GET /v1/ferrets/:ferretId/mcp': RouteHandler;
  readonly 'POST /v1/mcp/servers/preview': RouteHandler;
  readonly 'POST /v1/mcp/servers': RouteHandler;
} {
  return {
    'POST /v1/mcp/servers/preview': async call => {
      const request = await parseBody(call.request, SessionMcpPreviewRequestSchema);
      return await answer(() => subsystem.previewMachine(request));
    },
    'POST /v1/mcp/servers': async call => {
      const request = await parseBody(call.request, SessionMcpPreviewRequestSchema);
      return await answer(() => subsystem.addMachine(request));
    },
    'POST /v1/ferrets/:ferretId/mcp/project/preview': async call => {
      const id = ferretId(call);
      const request = await parseBody(call.request, SessionMcpPreviewRequestSchema);
      return await answer(() => subsystem.previewProject(id, request));
    },
    'POST /v1/ferrets/:ferretId/mcp/login/preview': async call => {
      const id = ferretId(call);
      const request = await parseBody(call.request, SessionMcpPreviewRequestSchema);
      return await answer(() => subsystem.previewLogin(id, request));
    },
    'POST /v1/ferrets/:ferretId/mcp/project': async call => {
      const id = ferretId(call);
      const request = await parseBody(call.request, SessionMcpAddRequestSchema);
      return await answer(() => subsystem.addProject(id, request));
    },
    'POST /v1/ferrets/:ferretId/mcp/login': async call => {
      const id = ferretId(call);
      const request = await parseBody(call.request, SessionMcpPreviewRequestSchema);
      return await answer(() => subsystem.addLogin(id, request, call.governance));
    },
    'GET /v1/ferrets/:ferretId/mcp': async call => {
      const id = ferretId(call);
      return await answer(() => subsystem.list(id));
    },
  };
}
