/**
 * MARKETPLACE SITES: the sites this machine reads (`GET|POST /v1/registry-sites`, `DELETE /v1/registry-sites/:id`) and the
 * files of a site it can make (`POST /v1/registry-site/preview`). All are a PERSON's (a ferret lists, never adds or makes):
 * adding makes this machine read an outside host, and making signs this registry's export. The preview WRITES NOTHING: it
 * answers every file in full, and the writer (the terminal or the app) writes exactly those bytes.
 */
import { ApiError, decodeParameter, jsonResponse, type ApiRoute } from '@ferretry/kernel/contract';
import { AUDIT, GUARD_NONE, USE } from '../../../contract/policy.ts';
import {
  AddRegistrySiteRequestSchema,
  MakeSiteRequestSchema,
  REGISTRY_SITE_OFFERS_PATH,
  REGISTRY_SITE_PREVIEW_PATH,
  REGISTRY_SITES_PATH,
  SiteListIdSchema,
  type MakeSitePreview,
  type SiteOffers,
  type RegistrySite,
  type RegistrySitesAnswer,
} from '../../../contract/index.ts';
import { parseBody } from '../body.ts';
import { isAgentCaller } from '../http.ts';
import type { RouteContext } from '../http.ts';
import { RegistryRefusal } from '../shared-registries/refusal.ts';
import { SiteAddressRefused } from '../sites/address.ts';
import { SiteReadFailed } from '../sites/reader.ts';
import { SiteRefusal, type SiteRefusalCode } from '../sites/service.ts';
import { REGISTRY_REFUSAL_STATUS } from './shared-registries.ts';
import type { SharedRegistryFile } from '../boundary.ts';

export interface SitesSubsystem {
  list(): Promise<RegistrySitesAnswer>;
  add(address: string): Promise<RegistrySite>;
  /** What an address offers, read once; nothing is kept. */
  offers(address: string): Promise<SiteOffers>;
  remove(id: ReturnType<typeof SiteListIdSchema.parse>): Promise<void>;
  /** The signed export of one registry, as the owner's own export makes it. */
  exportRegistry(registryId: string): Promise<SharedRegistryFile>;
  make(file: SharedRegistryFile, namespace: string): Promise<Omit<MakeSitePreview, 'registryId'>>;
}

const STATUS: Readonly<Record<SiteRefusalCode, number>> = {
  sites_full: 409,
  site_known: 409,
  site_unknown: 404,
};

function personOnly(context: RouteContext, act: string): void {
  if (!isAgentCaller(context)) return;
  throw new ApiError(403, `a ferret cannot ${act}; the owner does.`, 'forbidden');
}

async function answer(work: () => Promise<unknown>): Promise<ReturnType<typeof jsonResponse>> {
  try {
    return jsonResponse(await work());
  } catch (error) {
    if (error instanceof SiteAddressRefused) throw new ApiError(422, error.message, 'site_refused');
    if (error instanceof SiteReadFailed) throw new ApiError(422, error.message, 'site_unreadable');
    if (error instanceof SiteRefusal) throw new ApiError(STATUS[error.code], error.message, error.code);
    if (error instanceof RegistryRefusal)
      throw new ApiError(REGISTRY_REFUSAL_STATUS[error.refusal], error.message, error.refusal);
    throw error;
  }
}

const common = { minimum: 'operator', noStore: true, guard: GUARD_NONE, capability: USE.sharing } as const;

export function registrySiteRoutes(sites: SitesSubsystem): readonly ApiRoute[] {
  return [
    {
      ...common,
      method: 'GET',
      path: REGISTRY_SITES_PATH,
      caller: 'any',
      audit: { skip: 'a read of the addresses this machine reads for Find' },
      handle: async () => await answer(() => sites.list()),
    },
    {
      ...common,
      method: 'POST',
      path: REGISTRY_SITES_PATH,
      caller: 'person',
      audit: { record: AUDIT.registryChanged },
      handle: async context => {
        personOnly(context, 'add a marketplace site');
        const body = await parseBody(context.request, AddRegistrySiteRequestSchema, { maxBytes: 4_096 });
        return await answer(() => sites.add(body.address));
      },
    },
    {
      ...common,
      method: 'POST',
      path: REGISTRY_SITE_OFFERS_PATH,
      caller: 'person',
      audit: { skip: 'reads an outside address once and keeps nothing; adding the site is what is recorded' },
      handle: async context => {
        personOnly(context, 'read what a marketplace site offers');
        const body = await parseBody(context.request, AddRegistrySiteRequestSchema, { maxBytes: 4_096 });
        return await answer(() => sites.offers(body.address));
      },
    },
    {
      ...common,
      method: 'DELETE',
      path: `${REGISTRY_SITES_PATH}/:id`,
      caller: 'person',
      audit: { record: AUDIT.registryChanged },
      handle: async context => {
        personOnly(context, 'remove a marketplace site');
        const id = SiteListIdSchema.safeParse(decodeParameter(context.params.get('id') ?? '') ?? '');
        if (!id.success) throw new ApiError(404, 'This site is not added.', 'site_unknown');
        return await answer(async () => {
          await sites.remove(id.data);
          return { removed: id.data };
        });
      },
    },
    {
      ...common,
      method: 'POST',
      path: REGISTRY_SITE_PREVIEW_PATH,
      caller: 'person',
      audit: { record: AUDIT.registryExported },
      handle: async context => {
        personOnly(context, 'make a site from a registry');
        const body = await parseBody(context.request, MakeSiteRequestSchema, { maxBytes: 4_096 });
        return await answer(async () => {
          const file = await sites.exportRegistry(body.registryId);
          return { registryId: body.registryId, ...(await sites.make(file, body.namespace)) };
        });
      },
    },
  ];
}
