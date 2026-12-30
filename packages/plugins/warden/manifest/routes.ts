import { route, type RouteDecl } from '@ferretry/kernel/manifest';
import { cap } from '../contract/index.ts';
import { WARDEN_OVERRULED_AUDIT } from '../contract/command-overrule.ts';
import { WARDEN_STOP_ACKED_AUDIT } from '../contract/stops.ts';
import { WARDEN_SETUP_ANSWERED_AUDIT } from '../contract/setup-answer.ts';

const warden = cap('use');
const wardenConfigure = cap('configure');

/** Extra feature routes append here, preserving the existing route declaration order. */
export const extraRoutes = [
  route('GET /v1/warden/command-refusals', {
    minimum: 'operator',
    caller: 'person',
    capability: warden,
    noStore: true,
    audit: { skip: 'a read of masked command refusals and their one-use status' },
    guard: 'secrets',
  }),
  route('POST /v1/warden/command-overrule', {
    minimum: 'operator',
    caller: 'person',
    capability: wardenConfigure,
    noStore: true,
    audit: { record: WARDEN_OVERRULED_AUDIT },
    guard: { none: 'one immutable refusal id only' },
    idempotent: { via: 'kernel', reconcile: 'GET /v1/warden/command-refusals' },
  }),
  // A ferret (or the owner) takes a stop over; a ferret answers only what was asked of it, from its own login, never from its words.
  route('POST /v1/warden/stops/ack', {
    minimum: 'authenticated',
    caller: 'any',
    capability: warden,
    noStore: true,
    audit: { record: WARDEN_STOP_ACKED_AUDIT },
    guard: 'secrets',
    naturallyIdempotent: 'a stop already taken is refused with its taker, so the same answer twice changes nothing',
  }),
  route('GET /v1/warden/stops', {
    minimum: 'operator',
    caller: 'person',
    capability: warden,
    noStore: true,
    audit: { skip: 'a read of the open points: names and masked sentences' },
    guard: 'secrets',
  }),
  // Whether a person answered the Warden setup: only a person reads or writes it (the handler refuses a ferret and a connector).
  route('GET /v1/warden/setup-answer', {
    minimum: 'operator',
    caller: 'person',
    capability: warden,
    noStore: true,
    audit: { skip: 'a read of one word (none, saved, skipped or declined) and its instant' },
    guard: { none: 'a fixed word and an instant, no free text' },
  }),
  route('PUT /v1/warden/setup-answer', {
    minimum: 'operator',
    caller: 'person',
    capability: wardenConfigure,
    noStore: true,
    audit: { record: WARDEN_SETUP_ANSWERED_AUDIT },
    guard: { none: 'one fixed word only, no free text' },
    naturallyIdempotent: 'the same answer twice changes nothing; a different answer replaces the record',
  }),
] as const satisfies readonly RouteDecl[];
