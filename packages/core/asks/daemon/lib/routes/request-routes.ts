import { ferretOf } from '@ferretry/core-gate/contract';
import {
  type ApiResponse,
  type CallContext,
  NoEffectError,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  type AskFindQuery,
  type AskRow,
  type CloseInput,
  type RequestMeta,
  type SnoozeInput,
  SnoozeInputSchema,
  canPutAway,
  requestMark,
  AskIdSchema,
  EndReasonSchema,
  type Page,
  PromoteSchema,
  isOwner,
  notYourRequests,
  MOST_ENDS_ASKED,
} from '../../../contract/v2/index.ts';
import type { FerretReach } from './visibility.ts';
import { z } from 'zod';
import type { RequestsService } from '../requests/service.ts';
import { actorId, refusal, requestIdOf } from './ask-routes.ts';
import { parseBody } from './body.ts';

type Call = CallContext;

/** What the Requests page reads and does: the one core list of the owner's Requests, and the two things it does with one that no other core route does. */
export interface RequestRows {
  find(query: AskFindQuery): Promise<Page<AskRow>>;
  /** The stored row of an ask (what the machine's mark reads), or nothing. */
  row(ref: string): Promise<
    | {
        readonly kind: AskRow['type'];
        readonly raised_by: AskRow['raisedBy'];
        readonly raiser: string;
        readonly raise_key: string | null;
      }
    | undefined
  >;
  snooze(ref: never, input: SnoozeInput, meta: RequestMeta): Promise<void>;
  close(ref: never, input: CloseInput, meta: RequestMeta): Promise<void>;
  /** The button of an act that rests (`hung.ts`), at once. */
  showButton(ref: never, meta: RequestMeta): Promise<void>;
}

/** How many ended Requests the page lists after the open ones (the newest). */
const ENDED_REQUESTS_LISTED = 20;
/** The most open Requests one read gives (a page of the list; more than this is never really waiting at once). */
const OPEN_REQUESTS_LISTED = 200;

const EndSchema = z.strictObject({ reason: EndReasonSchema });

const pathId = (call: Call): string => {
  const parsed = AskIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
  if (!parsed.success) throw new NoEffectError(400, 'the id in the path is not an ask id', 'invalid');
  return parsed.data;
};

/**
 * The Request routes: the stack the Requests modal and the list draw (the owner's alone), a lead's one-time promotion of a ferret's raise,
 * and the end of a Request whose cause ended. `service` acts as the `asks` transport; the rules (who may promote, who may close) are the
 * service's and the store's own.
 */
export function requestRoutes(service: RequestsService, reads?: RequestRows, reach?: FerretReach) {
  const guarded =
    (handle: (call: Call) => Promise<ApiResponse>): RouteHandler =>
    async call => {
      try {
        return await handle(call);
      } catch (error) {
        return refusal(error);
      }
    };
  return {
    'GET /v1/requests': guarded(async call => {
      if (!isOwner(actorId(call))) throw new NoEffectError(404, 'not found', 'not-found');
      return jsonResponse({ rows: await service.list() });
    }),
    // The Requests PAGE's list, in the core so it works with the Agenda off: the open Requests that wait on the owner (each once: a twin only
    // when it is the only one that says it) and the ones that ended or were answered lately, newest first. The machine's own mark decides what
    // a Request is (`request-rows.ts`); nothing here reads a title.
    'GET /v1/requests/rows': guarded(async call => {
      if (!isOwner(actorId(call)) || reads === undefined) throw new NoEffectError(404, 'not found', 'not-found');
      const [open, parked, closed] = await Promise.all([
        reads.find({ requests: 'only', state: ['open'], in: 'me', sort: '-urgency', limit: OPEN_REQUESTS_LISTED }),
        // Later: open Requests the owner parked. `in: 'me'` leaves them out, and no Agenda list shows a Request, so without this
        // read a Request on Later would stand nowhere until it comes back (and could not be taken back).
        reads.find({ requests: 'only', state: ['open'], sort: '-at', limit: OPEN_REQUESTS_LISTED }),
        reads.find({
          requests: 'only',
          state: ['answered', 'dismissed'],
          sort: '-at',
          limit: ENDED_REQUESTS_LISTED * 2,
        }),
      ]);
      return jsonResponse({
        open: open.rows,
        later: [...parked.rows.filter(row => row.waiting === 'snoozed')].sort(
          (a, b) => Date.parse(a.snoozedUntil ?? '') - Date.parse(b.snoozedUntil ?? '') || a.id.localeCompare(b.id),
        ),
        ended: closed.rows.slice(0, ENDED_REQUESTS_LISTED),
        ...(open.next === null ? {} : { moreOpen: true }),
      });
    }),
    // A ferret's own Requests, for its chat: the owner and a device read any ferret's; a ferret reads its own and those of a ferret it started, and every other id gets the
    // same one sentence (it says nothing of whether that ferret exists). A reach that cannot answer counts as no.
    'GET /v1/ferrets/:ferretId/requests': guarded(async call => {
      const target = decodeParameter(call.params.get('ferretId') ?? '');
      if (target === undefined || target === '')
        throw new NoEffectError(400, 'the ferret id in the path is not usable', 'invalid_session_id');
      const caller = ferretOf(call);
      if (caller === undefined) actorId(call);
      else if (reach === undefined || !(await reach.mayTouch(caller, target).catch(() => false)))
        throw new NoEffectError(404, notYourRequests(target), 'not-found');
      return jsonResponse(await service.ferretRequests(target));
    }),
    // How the Requests a caller names by number stand and ended, the owner's: the list, a chat and an item then say one word (`requestSaid`), also once a Request has left every list.
    'GET /v1/requests/ends': guarded(async call => {
      if (!isOwner(actorId(call))) throw new NoEffectError(404, 'not found', 'not-found');
      const named = (new URL(call.request.url).searchParams.get('ids') ?? '').split(',').filter(each => each !== '');
      if (named.length === 0 || named.length > MOST_ENDS_ASKED)
        throw new NoEffectError(
          400,
          `name 1 to ${MOST_ENDS_ASKED} Request numbers in ids, separated by commas`,
          'invalid',
        );
      const ids = named.map(each => AskIdSchema.safeParse(each));
      if (ids.some(each => !each.success))
        throw new NoEffectError(400, 'ids holds a number that is not an ask id', 'invalid');
      return jsonResponse(await service.endsOf(ids.map(each => each.data as never)));
    }),
    'POST /v1/agendas/:id/promote': guarded(async call => {
      const body = await parseBody(call.request, PromoteSchema);
      return jsonResponse(
        await service.promote('asks', pathId(call) as never, body, { requestId: requestIdOf(call), by: actorId(call) }),
      );
    }),
    // LATER, for every Request (an approval, a device code and an ended login are notices: the agenda's answer takes only agenda rows). Until a
    // future instant, or `null` to take it back. The owner's, and only where the machine's mark says the row is a Request.
    'POST /v1/requests/:id/later': guarded(async call => {
      if (!isOwner(actorId(call)) || reads === undefined) throw new NoEffectError(404, 'not found', 'not-found');
      const body = await parseBody(call.request, SnoozeInputSchema);
      const id = pathId(call);
      const row = await reads.row(id);
      if (row === undefined) throw new NoEffectError(404, 'no such Request', 'not-found');
      if (
        requestMark({ type: row.kind, raisedBy: row.raised_by, raiser: row.raiser, raiseKey: row.raise_key }) !== 'own'
      )
        throw new NoEffectError(409, 'that is not a Request', 'not-a-request');
      await reads.snooze(id as never, body, { requestId: requestIdOf(call), by: actorId(call) });
      return jsonResponse({ later: body.until });
    }),
    // PUT AWAY: the owner takes an ended login or a signed-out GitHub account off the page. Nothing else: the ferret still waits for the rest.
    'POST /v1/requests/:id/put-away': guarded(async call => {
      if (!isOwner(actorId(call)) || reads === undefined) throw new NoEffectError(404, 'not found', 'not-found');
      const id = pathId(call);
      const row = await reads.row(id);
      if (row === undefined) throw new NoEffectError(404, 'no such Request', 'not-found');
      if (!canPutAway({ raiser: row.raiser, raiseKey: row.raise_key }))
        throw new NoEffectError(
          409,
          'only an ended login or a signed-out GitHub account can be put away',
          'not-put-away',
        );
      await reads.close(id as never, { reason: 'dismissed' }, { requestId: requestIdOf(call), by: actorId(call) });
      return jsonResponse({ putAway: true });
    }),
    // An act rests while its ferret reads what the person wrote. The person asks for its button now.
    'POST /v1/agendas/:id/show-button': guarded(async call => {
      if (!isOwner(actorId(call)) || reads === undefined) throw new NoEffectError(404, 'not found', 'not-found');
      await reads.showButton(pathId(call) as never, { requestId: requestIdOf(call), by: actorId(call) });
      return jsonResponse({ shown: true });
    }),
    'POST /v1/requests/:id/end': guarded(async call => {
      const body = await parseBody(call.request, EndSchema);
      return jsonResponse(
        await service.end('asks', pathId(call) as never, body.reason, {
          requestId: requestIdOf(call),
          by: actorId(call),
        }),
      );
    }),
  } as const;
}
