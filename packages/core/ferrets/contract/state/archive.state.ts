import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { IsoInstantSchema } from '../records.ts';

// ─── archive.json (today's archive registry, `lib/session/archive/registry.ts`) ────────────────────────────────

/** What stands in for a journal file's identity, as the index and the archive record it. */
export const JournalFingerprintSchema = z.strictObject({
  device: z.string(),
  inode: z.string(),
  size: z.number().int().nonnegative(),
  modifiedAtMs: z.number().nonnegative(),
});

/** One archived ferret: when it left the live set, and the index row it had. */
export const ArchivedFerretSchema = z.strictObject({
  archivedAt: IsoInstantSchema,
  /** The agent name the session answered to (`config.teammate`), so a name still addresses it. */
  name: z.string().optional(),
  /** The configuration's own `createdAt` and `updatedAt`, which a callsign's hold on its name is measured from. */
  configCreatedAt: z.string().optional(),
  configUpdatedAt: z.string().optional(),
  status: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  lastSequence: z.number().int().nonnegative(),
  journalLine: z.number().int().positive(),
  journal: JournalFingerprintSchema.nullable(),
});

/**
 * `archive.json`: one entry per archived ferret, by id. The state port stamps and checks `format: 1`, so the body
 * carries no `version` of its own (today's carried `version: 1`).
 */
export const ArchiveDocumentSchema = z.strictObject({
  sessions: z.record(z.string(), ArchivedFerretSchema),
});
export type ArchiveDocument = z.infer<typeof ArchiveDocumentSchema>;
export const ArchiveFile = defineState({
  name: 'archive',
  path: 'archive.json',
  store: 'json',
  format: 1,
  schema: ArchiveDocumentSchema,
});
