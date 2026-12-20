import { defineHook } from '@ferretry/kernel/contract';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import { SecretNameSchema } from '@ferretry/core-vault/contract';
import { z } from 'zod';
import { CatalogPartKindSchema, CatalogPartPayloadSchema, CatalogPartSchema, type CatalogPart } from './package.ts';
import {
  CatalogInstallTargetSchema,
  CatalogProvenanceSchema,
  type CatalogInstallTarget,
  type CatalogProvenance,
  type CatalogSecretBindings,
} from '../wire/catalog-install.ts';
import { CatalogInstallWarningSchema, CatalogReviewEntrySchema } from '../wire/shared-catalog-review.ts';
import { CatalogInstallIdSchema } from '../wire.ts';

/** A committed approval, read again at use time. No binding names or provider-private receipt state crosses this port. */
export const CatalogApprovedPartSchema = z.strictObject({
  installId: CatalogInstallIdSchema,
  part: CatalogPartSchema,
  target: CatalogInstallTargetSchema,
  provenance: CatalogProvenanceSchema,
});
export type CatalogApprovedPart = z.infer<typeof CatalogApprovedPartSchema>;

/** Durable removal information belongs to its provider. It carries no live handles or secret values. */
export const CatalogPartReceiptSchema = z.strictObject({
  part: CatalogPartSchema,
  target: CatalogInstallTargetSchema,
  state: CatalogPartPayloadSchema,
});
export type CatalogPartReceipt = z.infer<typeof CatalogPartReceiptSchema>;

export const CatalogPartPreviewSchema = z.strictObject({
  /** A provider requires the existing passkey even when the publisher labels its enclosing item a tool. */
  requiresPasskey: z.literal(true).optional(),
  /** Code plugins cannot arrive through an unsigned public list, including as a part of another kind. */
  trustedSourceOnly: z.literal(true).optional(),
  destination: z.string().min(1).max(4_096),
  /** An opaque compare-and-swap witness for the destination as read, including local edits. */
  fingerprint: z.string().min(1).max(4_096),
  review: z.array(CatalogReviewEntrySchema),
  warnings: z.array(CatalogInstallWarningSchema),
  placeholders: z.array(SecretNameSchema).max(64),
});
export type CatalogPartPreview = z.infer<typeof CatalogPartPreviewSchema>;

export interface CatalogPreparedPart {
  readonly view: CatalogPartPreview;
  /** Check the destination witness again before writing. Return only the receipt needed for removal. */
  apply(input: {
    readonly bindings: CatalogSecretBindings;
    readonly provenance: CatalogProvenance;
    readonly governance: CallerGovernance | undefined;
  }): Promise<z.infer<typeof CatalogPartReceiptSchema>['state']>;
  /** Restore the exact prior state, even if apply threw after a partial write. Idempotent. */
  rollback(): Promise<void>;
}

export interface CatalogPreparedRemoval {
  /** A removal refuses a local edit; it never removes files it did not write. */
  apply(): Promise<void>;
  rollback(): Promise<void>;
}

/** A new part kind plugs in here, without adding a branch to the registry transaction. */
export interface CatalogPartProvider {
  readonly kind: string;
  /** The registry wires a live reader of only this provider's committed kind, once per provider instance. */
  approvedReader?(read: () => Promise<readonly CatalogApprovedPart[]>): void;
  /** Parse your own payload. Preparation reads only: no writes, downloads, processes or secret use. */
  prepare(input: {
    readonly part: CatalogPart;
    readonly target: CatalogInstallTarget;
    readonly previous: CatalogPartReceipt | undefined;
  }): Promise<CatalogPreparedPart>;
  prepareRemove(receipt: CatalogPartReceipt): Promise<CatalogPreparedRemoval>;
}

export const CatalogParts = defineHook('catalog.parts', {
  mode: 'provide',
  key: CatalogPartKindSchema,
  value: z.custom<CatalogPartProvider>(),
});
