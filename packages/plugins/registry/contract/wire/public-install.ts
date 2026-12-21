/** A locator asks the daemon to obtain bytes; it never carries caller-asserted unsigned content or provenance. */
import { z } from 'zod';
import { RegistryInstallTargetSchema } from './registry-install.ts';
import { RegistryFindListIdSchema } from '../find.ts';
import {
  SharedRegistryItemIdSchema,
  RegistryItemNameSchema,
  RegistryItemKindSchema,
  RegistrySummarySchema,
  REGISTRY_MAX_ITEMS,
} from './shared-registry.ts';

const RegistryPublicLocatorSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('list'),
    list: RegistryFindListIdSchema,
    key: z.string().min(1).max(512),
    version: z.string().min(1).max(64),
  }),
  z.strictObject({
    type: z.literal('github'),
    owner: z.string().min(1).max(100),
    repo: z.string().min(1).max(100),
    ref: z.string().min(1).max(256),
    path: z.string().max(1024),
    name: RegistryItemNameSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('https'),
    url: z.string().min(1).max(8192),
    itemId: SharedRegistryItemIdSchema.optional(),
    name: RegistryItemNameSchema.optional(),
  }),
]);
export type RegistryPublicLocator = z.infer<typeof RegistryPublicLocatorSchema>;
export const RegistryPublicInstallPreviewRequestSchema = z.strictObject({
  public: RegistryPublicLocatorSchema,
  target: RegistryInstallTargetSchema,
  replaceEdited: z.literal(true).optional(),
});
export type RegistryPublicInstallPreviewRequest = z.infer<typeof RegistryPublicInstallPreviewRequestSchema>;

export const REGISTRY_PUBLIC_OPEN_PATH = '/v1/registry/public/open' as const;
export const RegistryPublicOpenRequestSchema = z.strictObject({ public: RegistryPublicLocatorSchema });
/** Selection facts only. The review obtains fresh bytes; no caller-supplied item is trusted at preview. */
export const RegistryPublicOpenedSchema = z.strictObject({
  locator: RegistryPublicLocatorSchema,
  source: z.enum(['registry', 'public']),
  fetchedFrom: z.url({ protocol: /^https$/u }).max(8192),
  queryOmitted: z.literal(true).optional(),
  items: z
    .array(
      z.strictObject({
        itemId: SharedRegistryItemIdSchema.optional(),
        kind: RegistryItemKindSchema,
        name: RegistryItemNameSchema,
        summary: RegistrySummarySchema,
      }),
    )
    .min(1)
    .max(REGISTRY_MAX_ITEMS),
});
export type RegistryPublicOpened = z.infer<typeof RegistryPublicOpenedSchema>;
