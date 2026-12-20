/** A locator asks the daemon to obtain bytes; it never carries caller-asserted unsigned content or provenance. */
import { z } from 'zod';
import { RegistryInstallTargetSchema } from './registry-install.ts';
import { RegistryFindListIdSchema } from '../find.ts';
import { SharedRegistryItemIdSchema, RegistryItemNameSchema } from './shared-registry.ts';

export const RegistryPublicLocatorSchema = z.discriminatedUnion('type', [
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
export const registryPublicPreviewPath = (scope: 'project' | 'runtime' | 'machine'): string =>
  `/v1/registry-installs/${scope}/public-preview`;
