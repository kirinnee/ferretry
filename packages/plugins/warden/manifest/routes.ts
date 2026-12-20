import { route } from '@ferretry/kernel/manifest';
import { cap } from '../contract/index.ts';
import { WARDEN_OVERRULED_AUDIT } from '../contract/command-overrule.ts';

const warden = cap('use');
const wardenConfigure = cap('configure');

/** Routes added beside the manifest's own list; the manifest spreads them at the end of its routes. */
export const EXTRA_ROUTES = [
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
];
