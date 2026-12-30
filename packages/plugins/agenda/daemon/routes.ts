import { createHash } from 'node:crypto';
import {
  AskConflictError,
  AskForbiddenError,
  AskIdSchema,
  AskNotFoundError,
  AskQueryError,
  AskRefusedError,
  type AsksApiV2,
  type AskFindQuery,
  type AskFull,
  ferretsOfAsk,
  listedBoard,
  RequestIdSchema,
  ringsAsNotice,
} from '@ferretry/core-asks/contract/v2';
import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import {
  ApiError,
  type CallContext,
  conditionalTag,
  decodeParameter,
  type FerretId,
  headerValue,
  jsonResponse,
  NoEffectError,
  queryValue,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import {
  AgendaClearAgentsRequestSchema,
  AgendaClearAgentsResultSchema,
  AgendaModePatchSchema,
  AgendaOpenPageSchema,
  AgendaOpenQuerySchema,
  DaemonAgendaActionSchema,
  DaemonAgendaAnswerSchema,
  DAEMON_AGENDA_ID,
  DaemonAgendaSchema,
  NoticesActedSchema,
  NoticesActSchema,
  PushSeenRequestSchema,
  PushSeenResponseSchema,
  CanWaitSchema,
  WAIT_TASKS_MAX,
  WaitPutSchema,
  WaitsSchema,
} from '../contract/index.ts';
import type { AccessBuzzApi } from '../contract/others.ts';
import { parseBody } from './lib/body.ts';
import type { Notices } from './lib/notices.ts';
import type { ItemWaits } from './lib/waits.ts';
import { MISSING_REQUEST_ID, REQUEST_ID_HEADER, REQUEST_ID_REUSED, requestPrincipal } from './lib/caller.ts';
import type { BuzzLedger } from './lib/buzz-service.ts';
import { waitingOnOwner } from './lib/buzz-policy.ts';
import { readRows } from './lib/find-pages.ts';
import type { AgendaAgentClearer } from './lib/clear-agents.ts';
import { AgendaModeError, type AgendaModeService } from './lib/agenda-mode.ts';
import { MachineAgendaError, type MachineAgendaView } from './lib/machine-agenda.ts';
import type { AgendaRollup } from './lib/rollup.ts';
import type { AskChildName, AskReads } from './lib/ask-reads.ts';
import { isCardAsk } from './lib/card-ask.ts';
import { markSeen, type SeenStore, tagsToClear } from './lib/seen.ts';

/** A strong validator over the page's exact JSON as served. */
const entityTag = (body: string): string => `"${createHash('sha256').update(body).digest('base64url')}"`;

const OWNER_ONLY = 'only the owner answers the machine agenda';
const OWNER_WAITS = 'only the owner puts an item off until something happens';

/**
 * Whether an ask made a buzz of its own: a task's ask (an item that only wants a Got it makes none), or one that was raised to ring ({@link ringsAsNotice},
 * the rule Access rings by).
 */
const askBuzzes = (ask: Pick<AskFull, 'about' | 'gotIt' | 'raisedBy' | 'request' | 'type' | 'urgency'>): boolean =>
  (isCardAsk(ask) && ask.gotIt === undefined) || ringsAsNotice(ask);

/** What the routes are built from. */
export interface AgendaRouteParts {
  readonly rollup: AgendaRollup;
  readonly reads: AskReads;
  readonly waits: Pick<ItemWaits, 'list' | 'canWait' | 'put'>;
  readonly notices: Pick<Notices, 'act'>;
  readonly clearer: AgendaAgentClearer;
  readonly modes: AgendaModeService;
  readonly machine: MachineAgendaView;
  readonly asks: Pick<AsksApiV2, 'show' | 'find'>;
  readonly ferrets: Pick<FerretsApi, 'mayTouch'>;
  /** Asks' own handlers for joining items; absent on a build of Asks without them. */
  readonly joins: AsksApiV2['itemJoinRoutes'];
  readonly ledger: Pick<BuzzLedger, 'forFerret'>;
  readonly seen: SeenStore;
  readonly access: () => Pick<AccessBuzzApi, 'clear'> | undefined;
  readonly now: () => Instant;
  readonly modeChanged: (ferret: string, enabled: boolean) => void;
}

/** Refuses a ferret's (or a warden's) credential on a route only the owner uses. Decided from the standing, never a header. */
function ownerOnly(call: CallContext, message: string): void {
  if (isFerretCall(call)) throw new ApiError(403, message, 'forbidden');
}

const ferretParam = (call: CallContext): string => {
  const decoded = decodeParameter(call.params.get('ferretId') ?? '');
  if (decoded === undefined || decoded === '')
    throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_ferret_id');
  return decoded;
};

/** The device behind a call: the paired device whose credential made it, or `undefined` (the host, a ferret). */
const callerDevice = (call: CallContext): string | undefined =>
  call.credential?.tokenClass === 'device' ? String(call.credential.principal.holder) : undefined;

const queryOf = (call: CallContext) => {
  const input: Record<string, unknown> = {};
  const after = queryValue(call.request, 'after');
  if (after !== undefined && after !== '') input.after = after;
  const limit = queryValue(call.request, 'limit');
  if (limit !== undefined && limit !== '') input.limit = /^[0-9]+$/u.test(limit) ? Number(limit) : limit;
  const view = queryValue(call.request, 'view');
  if (view !== undefined && view !== '') input.view = view;
  const parsed = AgendaOpenQuerySchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ApiError(
      400,
      `the page is not usable: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
      'invalid',
    );
  }
  return parsed.data;
};

/** The id an answer carries, or the 400 that says it must. */
function requestIdOf(call: CallContext): { readonly id: string; readonly by: string } {
  const given = headerValue(call.request, REQUEST_ID_HEADER)?.trim() ?? '';
  if (given === '')
    throw new ApiError(
      400,
      `an answer must carry ${REQUEST_ID_HEADER}: without it a resent answer is applied twice`,
      MISSING_REQUEST_ID,
    );
  const id = RequestIdSchema.safeParse(given);
  if (!id.success) throw new ApiError(400, `${REQUEST_ID_HEADER} is not a usable request id`, 'invalid_request');
  // WHO sent it is decided from the credential the connection proved, never from a header (requestPrincipal).
  return { id: id.data, by: requestPrincipal(call.credential) };
}

function machineFailure(error: unknown): never {
  if (
    error instanceof MachineAgendaError ||
    error instanceof AskForbiddenError ||
    error instanceof AskNotFoundError ||
    error instanceof AskConflictError ||
    error instanceof AskQueryError ||
    error instanceof AskRefusedError
  ) {
    const reason = error instanceof MachineAgendaError ? error.reason : error.code;
    const status =
      reason === 'not-found'
        ? 404
        : reason === 'forbidden'
          ? 403
          : ['read-only', 'full', 'ask_changed', 'stale', REQUEST_ID_REUSED].includes(reason)
            ? 409
            : reason === 'rate-limited'
              ? 429
              : reason === 'corrupt'
                ? 500
                : 400;
    throw new ApiError(status, error.message, reason);
  }
  throw error;
}

/** The Find query a read names, from its query string: lists are comma-separated, numbers are numbers; the engine validates the rest. */
const findQueryOf = (call: CallContext): AskFindQuery => {
  const query: Record<string, unknown> = {};
  const text = (name: string): string | undefined => {
    const value = queryValue(call.request, name);
    return value === undefined || value === '' ? undefined : value;
  };
  for (const name of ['type', 'state'] as const) {
    const value = text(name);
    if (value !== undefined) query[name] = value.split(',');
  }
  for (const name of ['in', 'key', 'requests', 'search', 'sort', 'cursor'] as const) {
    const value = text(name);
    if (value !== undefined) query[name] = value;
  }
  for (const name of ['limit', 'since'] as const) {
    const value = text(name);
    if (value !== undefined) query[name] = /^[0-9]+$/u.test(value) ? Number(value) : value;
  }
  return query as AskFindQuery;
};

/** The one ask a path names. */
const askParam = (call: CallContext): string => {
  const decoded = decodeParameter(call.params.get('ask') ?? '');
  if (decoded === undefined || decoded === '')
    throw new ApiError(400, 'the ask id in the path is not usable', 'invalid');
  return decoded;
};

const CHILDREN: ReadonlySet<string> = new Set(['tabs', 'messages', 'versions']);

const noJoins = async (): Promise<never> => {
  throw new NoEffectError(503, 'joining items is not available on this build', 'unavailable');
};

/** The routes Agenda declares, one handler each (today's descriptors live in the manifest). */
export function agendaRoutes(parts: AgendaRouteParts) {
  const ferretMayTouch = (call: CallContext, target: string): void => {
    const caller = ferretOf(call);
    // G43: a ferret touches only its own agenda mode (a lead also its helpers'); the owner touches any.
    if (caller !== undefined && !parts.ferrets.mayTouch(caller, target as FerretId))
      throw new ApiError(403, 'a ferret may switch only its own agenda mode (a lead also its helpers’)', 'forbidden');
  };
  const modeFailure = (error: unknown): never => {
    if (error instanceof AgendaModeError) throw new ApiError(404, error.message, 'not-found');
    throw error;
  };

  return {
    'POST /v1/agendas/:id/merge': parts.joins?.['POST /v1/agendas/:id/merge'] ?? noJoins,
    'POST /v1/agendas/:id/unmerge': parts.joins?.['POST /v1/agendas/:id/unmerge'] ?? noJoins,
    'POST /v1/agendas/:id/reply': parts.joins?.['POST /v1/agendas/:id/reply'] ?? noJoins,
    'GET /v1/agenda/open': (async call => {
      const page = AgendaOpenPageSchema.parse(await parts.rollup.page(queryOf(call)));
      // The tag is a digest of the exact page served, so a device that holds this page asks again for the cost of a header (`304`).
      const answer = jsonResponse(page);
      const { etag, held } = conditionalTag(call.request, entityTag(answer.body));
      const headers = new Map(answer.headers);
      headers.set('etag', etag);
      if (held) {
        headers.delete('content-type');
        return { status: 304, headers, body: '' };
      }
      return { ...answer, headers };
    }) satisfies RouteHandler,

    'GET /v1/agenda/asks': (async call => {
      const page = await parts.reads.find(findQueryOf(call)).catch(machineFailure);
      // The tag is a digest of the exact page served, so a device that holds this page asks again for the cost of a header (`304`).
      const answer = jsonResponse(page);
      const { etag, held } = conditionalTag(call.request, entityTag(answer.body));
      const headers = new Map(answer.headers);
      headers.set('etag', etag);
      if (held) {
        headers.delete('content-type');
        return { status: 304, headers, body: '' };
      }
      return { ...answer, headers };
    }) satisfies RouteHandler,

    'GET /v1/agenda/asks/:ask': (async call =>
      jsonResponse(await parts.reads.show(askParam(call)).catch(machineFailure))) satisfies RouteHandler,

    'GET /v1/agenda/asks/:ask/:child': (async call => {
      const child = call.params.get('child') ?? '';
      if (!CHILDREN.has(child)) throw new ApiError(404, 'no such page of an ask', 'not-found');
      const limit = queryValue(call.request, 'limit');
      const cursor = queryValue(call.request, 'cursor');
      return jsonResponse(
        await parts.reads
          .child(askParam(call), child as AskChildName, {
            ...(limit !== undefined && /^[0-9]+$/u.test(limit) ? { limit: Number(limit) } : {}),
            ...(cursor === undefined || cursor === '' ? {} : { cursor }),
          })
          .catch(machineFailure),
      );
    }) satisfies RouteHandler,

    'POST /v1/agenda/clear-agents': (async call => {
      ownerOnly(call, 'only the owner can clear ferrets’ agenda items');
      const request = await parseBody(call.request, AgendaClearAgentsRequestSchema);
      const by = requestPrincipal(call.credential);
      const dryRun = request.dryRun === true;
      const result =
        request.ferret !== undefined
          ? await parts.clearer.ofFerret(request.ferret as FerretId, { dryRun, by }).catch(machineFailure)
          : dryRun
            ? await parts.clearer.preview()
            : await parts.clearer.clear(by);
      return jsonResponse(AgendaClearAgentsResultSchema.parse(result));
    }) satisfies RouteHandler,

    'GET /v1/ferrets/:ferretId/agenda-mode': (async call => {
      const ferret = ferretParam(call);
      ferretMayTouch(call, ferret);
      return jsonResponse(await parts.modes.get(ferret).catch(modeFailure));
    }) satisfies RouteHandler,

    'PATCH /v1/ferrets/:ferretId/agenda-mode': (async call => {
      const ferret = ferretParam(call);
      ferretMayTouch(call, ferret);
      const request = await parseBody(call.request, AgendaModePatchSchema);
      const outcome = await parts.modes.set(ferret, request.enabled).catch(modeFailure);
      parts.modeChanged(ferret, request.enabled);
      return jsonResponse({ ferret, enabled: request.enabled, ...outcome });
    }) satisfies RouteHandler,

    'POST /v1/agenda/notices': (async call => {
      ownerOnly(call, 'only the owner sees a notice or presses Got it');
      const request = await parseBody(call.request, NoticesActSchema);
      const done = await parts.notices.act(request, requestPrincipal(call.credential)).catch(machineFailure);
      return jsonResponse(NoticesActedSchema.parse({ done }));
    }) satisfies RouteHandler,

    // Later until something happens. The owner's only: the words name ferrets, tasks and pull requests.
    'GET /v1/agenda/waits': (async call => {
      ownerOnly(call, OWNER_WAITS);
      return jsonResponse(WaitsSchema.parse(await parts.waits.list()));
    }) satisfies RouteHandler,

    'GET /v1/agenda/waits/:ask': (async call => {
      ownerOnly(call, OWNER_WAITS);
      const tasks = (queryValue(call.request, 'tasks') ?? '')
        .split(',')
        .filter(id => /^[BFIC][1-9][0-9]{0,8}$/u.test(id));
      const can = await parts.waits.canWait(askParam(call), tasks.slice(0, WAIT_TASKS_MAX)).catch(machineFailure);
      return jsonResponse(CanWaitSchema.parse({ can }));
    }) satisfies RouteHandler,

    'PUT /v1/agenda/waits/:ask': (async call => {
      ownerOnly(call, OWNER_WAITS);
      const { on, until, tasks } = await parseBody(call.request, WaitPutSchema);
      await parts.waits.put(askParam(call), on, until, tasks).catch(machineFailure);
      return jsonResponse({ kept: true });
    }) satisfies RouteHandler,

    'POST /v1/push/seen': (async call => {
      const body = await parseBody(call.request, PushSeenRequestSchema);
      const shown = AskIdSchema.safeParse(body.agendaId);
      const ask = shown.success ? await parts.asks.show(shown.data) : undefined;
      // Ids are machine-wide now: the ask must still be the one the body's board names (a ferret's, or the machine's own).
      if (ask === undefined || (ferretsOfAsk(ask)[0] ?? DAEMON_AGENDA_ID) !== body.sessionId)
        throw new ApiError(404, 'no ask with that id on that board', 'push_not_found');
      await markSeen(parts.seen, body.sessionId, body.agendaId, parts.now());
      const buzzes = await parts.ledger.forFerret(body.sessionId);
      const others = waitingOnOwner(
        (await readRows(parts.asks, { in: `ferret:${body.sessionId}`, state: ['open'] }, 1)).rows,
      ).filter(other => other.id !== body.agendaId);
      const tags = tagsToClear(body.sessionId, ask, {
        // The ask buzz is Access's (its ledger is not Agenda's to read), so the fact is the ask's own kind: a card's ask or a buzzed notice.
        askBuzzed: askBuzzes(ask),
        stopBuzzed: buzzes.some(record => record.kind === 'stopped'),
        othersWaiting: others.length > 0,
      });
      const clear = parts.access()?.clear;
      const told = tags.length > 0 && clear !== undefined ? await clear(tags, callerDevice(call)) : 0;
      return jsonResponse(PushSeenResponseSchema.parse({ cleared: told > 0, tags }));
    }) satisfies RouteHandler,

    'GET /v1/machine/agenda': (async call => {
      ownerOnly(call, OWNER_ONLY);
      return jsonResponse(DaemonAgendaSchema.parse(listedBoard(await parts.machine.list().catch(machineFailure))));
    }) satisfies RouteHandler,

    'GET /v1/machine/agenda/:id': (async call => {
      ownerOnly(call, OWNER_ONLY);
      const id = decodeParameter(call.params.get('id') ?? '');
      if (id === undefined || id === '') throw new ApiError(400, 'the ask id in the path is not usable', 'invalid');
      return jsonResponse(await parts.machine.find(id).catch(machineFailure));
    }) satisfies RouteHandler,

    'POST /v1/machine/agenda': (async call => {
      ownerOnly(call, OWNER_ONLY);
      const action = await parseBody(call.request, DaemonAgendaActionSchema);
      // An answer to the machine agenda (a resolve or a dismiss) is applied once per request id, as a ferret's is.
      // v2 applies every owner verb once per request id. A resolve or a dismiss MUST carry one; a snooze or an unsnooze, which
      // set a state and not a count, take a fresh one when the client sent none.
      const request =
        action.action === 'resolve' || action.action === 'dismiss'
          ? requestIdOf(call)
          : headerValue(call.request, REQUEST_ID_HEADER)?.trim()
            ? requestIdOf(call)
            : { id: `agenda.${crypto.randomUUID()}`, by: requestPrincipal(call.credential) };
      return jsonResponse(
        DaemonAgendaAnswerSchema.parse(await parts.machine.act(action, request).catch(machineFailure)),
      );
    }) satisfies RouteHandler,
  } as const;
}
