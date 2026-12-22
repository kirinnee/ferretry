import { endpoint, endpoints, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import {
  SearchViewSchema,
  SearchSetupRequestSchema,
  SearchSetupResultSchema,
  SearchTestRequestSchema,
  SearchTestResultSchema,
} from './wire.ts';

/** Web search's JSON routes, shared by the daemon and settings screen. */
export const SearchEndpoints = endpoints({
  view: endpoint('GET /v1/web-search', { response: SearchViewSchema }),
  setup: endpoint('PUT /v1/web-search/setup', {
    request: SearchSetupRequestSchema,
    maxBytes: MAX_TEXT_BODY_BYTES,
    response: SearchSetupResultSchema,
  }),
  test: endpoint('POST /v1/web-search/test', {
    request: SearchTestRequestSchema,
    maxBytes: MAX_TEXT_BODY_BYTES,
    response: SearchTestResultSchema,
  }),
});
