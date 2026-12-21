import { defineHook } from '@ferretry/kernel/contract';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import { SecretNameSchema } from '@ferretry/core-vault/contract';
import { z } from 'zod';
import { RegistryPartKindSchema, RegistryPartPayloadSchema, RegistryPartSchema, type RegistryPart } from './package.ts';
import {
  RegistryInstallTargetSchema,
  RegistryProvenanceSchema,
  type RegistryInstallTarget,
  type RegistryProvenance,
  type RegistrySecretBindings,
} from '../wire/registry-install.ts';
import { RegistryInstallWarningSchema, RegistryReviewEntrySchema } from '../wire/shared-registry-review.ts';
import { RegistryInstallIdSchema } from '../wire.ts';

/** A committed approval, read again at use time. No binding names or provider-private receipt state crosses this port. */
export const RegistryApprovedPartSchema = z.strictObject({
  installId: RegistryInstallIdSchema,
  part: RegistryPartSchema,
  target: RegistryInstallTargetSchema,
  provenance: RegistryProvenanceSchema,
});
export type RegistryApprovedPart = z.infer<typeof RegistryApprovedPartSchema>;

/** Durable removal information belongs to its provider. It carries no live handles or secret values. */
export const RegistryPartReceiptSchema = z.strictObject({
  part: RegistryPartSchema,
  target: RegistryInstallTargetSchema,
  state: RegistryPartPayloadSchema,
});
export type RegistryPartReceipt = z.infer<typeof RegistryPartReceiptSchema>;

export const RegistryPartPreviewSchema = z.strictObject({
  /** A provider requires the existing passkey even when the publisher labels its enclosing item a tool. */
  requiresPasskey: z.literal(true).optional(),
  /** Code plugins cannot arrive through an unsigned public list, including as a part of another kind. */
  trustedSourceOnly: z.literal(true).optional(),
  destination: z.string().min(1).max(4_096),
  /** An opaque compare-and-swap witness for the destination as read, including local edits. */
  fingerprint: z.string().min(1).max(4_096),
  review: z.array(RegistryReviewEntrySchema),
  warnings: z.array(RegistryInstallWarningSchema),
  placeholders: z.array(SecretNameSchema).max(64),
});
export type RegistryPartPreview = z.infer<typeof RegistryPartPreviewSchema>;

export interface RegistryPreparedPart {
  readonly view: RegistryPartPreview;
  /** Check the destination witness again before writing. Return only the receipt needed for removal. */
  apply(input: {
    readonly bindings: RegistrySecretBindings;
    readonly provenance: RegistryProvenance;
    readonly governance: CallerGovernance | undefined;
  }): Promise<z.infer<typeof RegistryPartReceiptSchema>['state']>;
  /** Restore the exact prior state, even if apply threw after a partial write. Idempotent. */
  rollback(): Promise<void>;
}

export interface RegistryPreparedRemoval {
  /** A removal refuses a local edit; it never removes files it did not write. */
  apply(): Promise<void>;
  rollback(): Promise<void>;
  /** Told once the registry has written the removal down, never before: what must outlive a rollback is dropped here. */
  committed?(): Promise<void>;
}

/** A new part kind plugs in here, without adding a branch to the registry transaction. */
export interface RegistryPartProvider {
  readonly kind: string;
  /** A locally approved source owned by this provider. It reads only; Registry owns review, signing and publication. */
  source?(id: string): Promise<{
    readonly part: RegistryPart;
    readonly summary: string;
    readonly publishedAt: string;
    readonly review: readonly z.infer<typeof RegistryReviewEntrySchema>[];
    readonly warnings: readonly z.infer<typeof RegistryInstallWarningSchema>[];
    readonly problems: readonly { readonly subject: string; readonly reason: string }[];
  }>;
  /** The registry wires a live reader of only this provider's committed kind, once per provider instance. */
  approvedReader?(read: () => Promise<readonly RegistryApprovedPart[]>): void;
  /** Validate portable publisher bytes using the same parser as prepare, without a destination, writes or builds. */
  check?(part: RegistryPart): Promise<void>;
  /** Parks (`reason`) or releases (`undefined`) what a receipt installed, on purpose: a withdrawal or a blocked publisher. A provider with nothing to stop leaves it out. */
  hold?(receipt: RegistryPartReceipt, reason: string | undefined): Promise<void>;
  /** A receipt may outlive removal through its owning plugin's settings. It remains forgettable, not a live install. */
  status?(receipt: RegistryPartReceipt): Promise<'removed' | undefined>;
  /** Parse your own payload. Preparation reads only: no writes, downloads, processes or secret use. */
  prepare(input: {
    readonly part: RegistryPart;
    readonly target: RegistryInstallTarget;
    readonly previous: RegistryPartReceipt | undefined;
    /** The owner's held review chose to replace local edits. Tools and ACP may ignore this choice. */
    readonly replaceEdited?: true;
  }): Promise<RegistryPreparedPart>;
  prepareRemove(receipt: RegistryPartReceipt): Promise<RegistryPreparedRemoval>;
}

export const RegistryParts = defineHook('registry.parts', {
  mode: 'provide',
  key: RegistryPartKindSchema,
  value: z.custom<RegistryPartProvider>(),
});
