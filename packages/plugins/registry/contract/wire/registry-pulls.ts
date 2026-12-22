/**
 * PULLED ITEMS (docs/registry.md § Pulled items): what a publisher took back, and the publishers this machine will not run
 * code plugins from. Two facts, both about THIS machine:
 *
 * - **Withdrawn.** A publisher's signed list names the items it withdrew. A paired device reads that list and hands it to the
 *   machine, which checks the signature itself and marks the installs it holds. A withdrawn item keeps working, gets no
 *   updates and cannot be installed again; a withdrawn code plugin is parked at once.
 * - **Blocked.** A person's choice about a whole publisher: its code plugins are parked at once and no new one installs.
 *   Unblocking reverses it. Names and ids only; nothing an item holds.
 */
import { z } from 'zod';
import { DaemonIdSchema, InstantSchema } from './foreign.ts';
import { RegistryLabelSchema, SignedRegistryManifestSchema } from './shared-registry.ts';
import { RegistryInstallIdSchema } from '../wire.ts';

export const REGISTRY_PULLS_PATH = '/v1/registry-pulls' as const;
export const REGISTRY_PULLS_WITHDRAWN_PATH = `${REGISTRY_PULLS_PATH}/withdrawn` as const;
export const REGISTRY_PULLS_BLOCKED_PATH = `${REGISTRY_PULLS_PATH}/blocked` as const;

/** `DELETE <REGISTRY_PULLS_BLOCKED_PATH>/:publisher`. */
export const registryPullsBlockedPath = (publisher: string): string =>
  `${REGISTRY_PULLS_BLOCKED_PATH}/${encodeURIComponent(publisher)}`;

/** The most publishers one machine blocks. Far more than anyone subscribes to; it keeps the record small. */
export const REGISTRY_BLOCKED_MAX = 200;

/** `POST <REGISTRY_PULLS_WITHDRAWN_PATH>`: a publisher's signed list, as a paired device read it. The machine verifies it. */
export const RegistryWithdrawalReportSchema = z.strictObject({ signedManifest: SignedRegistryManifestSchema });
export type RegistryWithdrawalReport = z.infer<typeof RegistryWithdrawalReportSchema>;

/** What the machine now holds as withdrawn from that registry, and how many code plugins it parked because of it. */
export const RegistryWithdrawalAnswerSchema = z.strictObject({
  withdrawn: z
    .array(z.strictObject({ installId: RegistryInstallIdSchema, itemId: z.string().min(1).max(128) }))
    .max(2_000),
  parked: z.number().int().nonnegative(),
  /** Code plugins this pass could not park or release. Their provider failed; the machine tries them again, and says so. */
  incomplete: z.number().int().nonnegative(),
});
export type RegistryWithdrawalAnswer = z.infer<typeof RegistryWithdrawalAnswerSchema>;

export const RegistryBlockedPublisherSchema = z.strictObject({
  publisher: DaemonIdSchema,
  /** The name the publisher gave itself when it was blocked. The person's own label is the app's to show. */
  name: RegistryLabelSchema,
  at: InstantSchema,
  /** Code plugins of THIS publisher this machine could not park yet. Absent when none: the block is complete. */
  incomplete: z.number().int().positive().optional(),
});
export type RegistryBlockedPublisher = z.infer<typeof RegistryBlockedPublisherSchema>;

/** `POST <REGISTRY_PULLS_BLOCKED_PATH>`. */
export const RegistryBlockRequestSchema = z.strictObject({ publisher: DaemonIdSchema, name: RegistryLabelSchema });
export type RegistryBlockRequest = z.infer<typeof RegistryBlockRequestSchema>;

/** `GET <REGISTRY_PULLS_PATH>`, and what a block or an unblock answers (with how many plugins it parked or let go). */
export const RegistryPullsSchema = z.strictObject({
  blocked: z.array(RegistryBlockedPublisherSchema).max(REGISTRY_BLOCKED_MAX),
  changed: z.number().int().nonnegative().optional(),
  /** Plugins the pass could not park or release (their provider failed). The machine tries them again at boot and next pass. */
  incomplete: z.number().int().nonnegative().optional(),
});
export type RegistryPulls = z.infer<typeof RegistryPullsSchema>;
