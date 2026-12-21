/** A browser hands over signed bytes, never the URL fragment, decryption key or fetch token. */
import { z } from 'zod';
import { DaemonIdSchema, InstantSchema } from './foreign.ts';
import { SharedRegistryLinkBundleSchema } from './shared-registry-link.ts';
import { RegistryInstallPreviewIdSchema, RegistryInstallTargetSchema } from './registry-install.ts';
import { RegistryLinkProvenanceSchema } from './registry-provenance.ts';
import { RegistrySummarySchema } from './shared-registry.ts';

export const REGISTRY_LINK_OPEN_PATH = '/v1/registry/links/open';
export const RegistryLinkReadySchema = z.strictObject({
  ready: z.literal(true),
  scopes: z.array(z.enum(['machine', 'project', 'runtime'])).max(3),
});
export const LINK_GONE_SENTENCE = 'This link no longer works. It ended or was already used. Ask for a new one.';
export const LINK_REVIEW_ENDED_SENTENCE = 'The review ended. Ask for a new link.';

export const RegistryLinkOpenRequestSchema = z.strictObject({
  publisher: DaemonIdSchema,
  bundle: SharedRegistryLinkBundleSchema,
});
export type RegistryLinkOpenRequest = z.infer<typeof RegistryLinkOpenRequestSchema>;
export const RegistryLinkOpenedSchema = z.strictObject({
  openedId: RegistryInstallPreviewIdSchema,
  expiresAt: InstantSchema,
  provenance: RegistryLinkProvenanceSchema,
  summary: RegistrySummarySchema,
  kind: z.enum(['one-time', 'public']),
});
export type RegistryLinkOpened = z.infer<typeof RegistryLinkOpenedSchema>;
export const RegistryLinkResumeRequestSchema = z.strictObject({ openedId: RegistryInstallPreviewIdSchema });
export const RegistryLinkInstallPreviewRequestSchema = z.strictObject({
  openedId: RegistryInstallPreviewIdSchema,
  target: RegistryInstallTargetSchema,
  replaceEdited: z.literal(true).optional(),
  allowOlder: z.literal(true).optional(),
});
export type RegistryLinkInstallPreviewRequest = z.infer<typeof RegistryLinkInstallPreviewRequestSchema>;
