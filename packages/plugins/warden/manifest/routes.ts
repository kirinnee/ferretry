import { route, type RouteDecl } from '@ferretry/kernel/manifest';
import { cap } from '../contract/index.ts';
import { WARDEN_OVERRULED_AUDIT } from '../contract/command-overrule.ts';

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
  // Claude's own PermissionRequest hook asks, in the ferret's OWN credential, whether a plain read may simply run. Answers `allow` or nothing.
  route('POST /v1/warden/permission-request', {
    minimum: 'operator',
    caller: 'any',
    capability: warden,
    noStore: true,
    audit: { skip: 'a hook question about the ferret itself; the Warden writes its own Activity row for an allowed one' },
    guard: { none: 'takes Claude’s hook JSON under a 32 KiB bound and answers only Claude’s allow text or nothing' },
    naturallyIdempotent: 'a repeat judges the same input again and answers the same or nothing; one question is allowed once',
  }),
] as const satisfies readonly RouteDecl[];
