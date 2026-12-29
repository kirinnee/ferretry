import { endpoint, endpoints, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import {
  PackCleanUpJobResultSchema,
  PackCleanUpRequestSchema,
  PackCleanUpStartSchema,
  PackInventorySchema,
  PackRoutingAcceptRequestSchema,
  PackRoutingWriteResultSchema,
} from './cleanup.ts';
import { PackMessagesSchema } from './messages.ts';
import { PackEventsSchema, PackTableSchema } from './table.ts';
import {
  FerretPackPatchSchema,
  FerretPackPatchResultSchema,
  FerretPackSwitchSchema,
  PackRecommendationSchema,
  PackRecommendRequestSchema,
  PackViewSchema,
} from './wire.ts';

/** Pack mode's JSON routes, shared by the daemon, CLI and app. */
export const PacksEndpoints = endpoints({
  view: endpoint('GET /v1/pack', { response: PackViewSchema }),
  inventory: endpoint('GET /v1/pack/inventory', { response: PackInventorySchema }),
  cleanUp: endpoint('POST /v1/pack/routing/clean-up', {
    request: PackCleanUpRequestSchema,
    maxBytes: MAX_TEXT_BODY_BYTES,
    response: PackCleanUpStartSchema,
  }),
  job: endpoint('GET /v1/pack/routing/jobs/:jobId', { response: PackCleanUpJobResultSchema }),
  accept: endpoint('POST /v1/pack/routing/accept', {
    request: PackRoutingAcceptRequestSchema,
    maxBytes: MAX_TEXT_BODY_BYTES,
    response: PackRoutingWriteResultSchema,
  }),
  undo: endpoint('POST /v1/pack/routing/undo', { response: PackRoutingWriteResultSchema }),
  recommend: endpoint('POST /v1/pack/recommend', {
    request: PackRecommendRequestSchema,
    maxBytes: MAX_TEXT_BODY_BYTES,
    response: PackRecommendationSchema,
  }),
  table: endpoint('GET /v1/ferrets/:ferretId/pack', { response: PackTableSchema }),
  events: endpoint('GET /v1/ferrets/:ferretId/pack/events', { response: PackEventsSchema }),
  messages: endpoint('GET /v1/ferrets/:ferretId/pack/messages', { response: PackMessagesSchema }),
  readSwitch: endpoint('GET /v1/ferrets/:ferretId/pack/switch', { response: FerretPackSwitchSchema }),
  setSwitch: endpoint('PATCH /v1/ferrets/:ferretId/pack', {
    request: FerretPackPatchSchema,
    maxBytes: MAX_TEXT_BODY_BYTES,
    response: FerretPackPatchResultSchema,
  }),
});
