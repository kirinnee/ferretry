import { z } from 'zod';
import { RegistryVisibilitySchema } from './shared-registry.ts';
import { StepUpAssertionSchema } from './member-passkeys.ts';

export const RegistryVisibilityRequestSchema = z.strictObject({
  visibility: RegistryVisibilitySchema,
  confirmation: StepUpAssertionSchema.optional(),
});
export const RegistryPublicLinkSchema = z.strictObject({ link: z.string().url(), notice: z.string() });
export type RegistryPublicLink = z.infer<typeof RegistryPublicLinkSchema>;

export const PUBLIC_REGISTRY_RELAY_NOTICE =
  'If this link uses the relay, the relay sees this machine’s fingerprint, the person’s IP address, when they connect and how much is sent. It can tell someone opened the link. It cannot read the registry or its items. Sizes and timing can suggest how many items it holds and when they change.';
