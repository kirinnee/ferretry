import { route } from '@ferretry/kernel/manifest';
import { AUDIT, GUARD_NONE, SKIP_READ, USE } from '../contract/index.ts';
import { REGISTRY_SITE_OFFERS_PATH, REGISTRY_SITE_PREVIEW_PATH, REGISTRY_SITES_PATH } from '../contract/index.ts';

const common = { minimum: 'operator', noStore: true, guard: GUARD_NONE, capability: USE.sharing } as const;

/** Marketplace sites: the ones this machine reads, and the files of one it can make. A person's, never a ferret's. */
export const siteRoutesDeclaration = [
  route(`GET ${REGISTRY_SITES_PATH}`, { ...common, caller: 'any', audit: SKIP_READ }),
  route(`POST ${REGISTRY_SITES_PATH}`, {
    ...common,
    caller: 'person',
    naturallyIdempotent: 'adding a site already added is refused (site_known); nothing is kept twice',
    audit: { record: AUDIT.registryChanged },
  }),
  route(`POST ${REGISTRY_SITE_OFFERS_PATH}`, {
    ...common,
    caller: 'person',
    naturallyIdempotent:
      'reads an outside address and answers what it offers; it keeps nothing, so repeating it changes nothing',
    audit: SKIP_READ,
  }),
  route(`DELETE ${REGISTRY_SITES_PATH}/:id`, {
    ...common,
    caller: 'person',
    naturallyIdempotent: 'removing a site that is gone answers 404; nothing is removed twice',
    audit: { record: AUDIT.registryChanged },
  }),
  route(`POST ${REGISTRY_SITE_PREVIEW_PATH}`, {
    ...common,
    caller: 'person',
    naturallyIdempotent: 'signs and answers files; it writes nothing, so repeating it changes nothing here',
    audit: { record: AUDIT.registryExported },
  }),
];
