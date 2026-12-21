import { route } from '@ferretry/kernel/manifest';
import { AUDIT, CONFIGURE, GUARD_NONE, SKIP_READ, USE } from '../contract/index.ts';
import { REGISTRY_PULLS_BLOCKED_PATH, REGISTRY_PULLS_PATH, REGISTRY_PULLS_WITHDRAWN_PATH } from '../contract/index.ts';

const common = { minimum: 'operator', noStore: true, guard: GUARD_NONE } as const;

/** Pulled items: what a publisher withdrew, and the publishers whose code plugins this machine will not run. A person's, never a ferret's. */
export const pullsRoutesDeclaration = [
  route(`GET ${REGISTRY_PULLS_PATH}`, { ...common, caller: 'any', capability: USE.fleet, audit: SKIP_READ }),
  route(`POST ${REGISTRY_PULLS_WITHDRAWN_PATH}`, {
    ...common,
    caller: 'person',
    capability: USE.fleet,
    naturallyIdempotent:
      'the same signed list marks the same installs and parks the same plugins; repeating it changes nothing',
    audit: { record: AUDIT.fleetConfigured },
  }),
  route(`POST ${REGISTRY_PULLS_BLOCKED_PATH}`, {
    ...common,
    caller: 'person',
    capability: CONFIGURE.fleet,
    naturallyIdempotent: 'blocking a publisher that is blocked keeps its first record; nothing is kept twice',
    audit: { record: AUDIT.fleetConfigured },
  }),
  route(`DELETE ${REGISTRY_PULLS_BLOCKED_PATH}/:publisher`, {
    ...common,
    caller: 'person',
    capability: CONFIGURE.fleet,
    naturallyIdempotent: 'unblocking a publisher that is not blocked changes nothing',
    audit: { record: AUDIT.fleetConfigured },
  }),
];
