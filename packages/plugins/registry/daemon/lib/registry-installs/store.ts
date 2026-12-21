/**
 * What this machine remembers about the registry items it installed (`<FY_HOME>/state/registry-installs.json`).
 *
 * Four facts, all written only when an install lands: the installs themselves with the SHA-256 of
 * everything each one wrote (so an edit made here since is found, not overwritten), which publishers
 * this machine has installed from, which publisher each registry is PINNED to, and the highest manifest
 * revision seen per registry. A pin outlives the installs it came from: removing the last install of a
 * registry does not make its next publisher a first one.
 */
import {
  RegistryInstallIdSchema,
  RegistryInstallTargetSchema,
  RegistryProvenanceSchema,
  RegistrySecretBindingsSchema,
  DaemonIdSchema,
  InstantSchema,
  SharedRegistryIdSchema,
} from '../boundary.ts';
import { z } from 'zod';
import { RegistryPartReceiptSchema } from '../../../contract/items/parts.ts';
import { RegistryPackageSchema } from '../../../contract/items/package.ts';

export const REGISTRY_INSTALLS_SCHEMA_VERSION = 1 as const;

/** One thing an install wrote. `entry` names a server inside a shared `.mcp.json`; otherwise `path` is a whole file. */
export const RegistryInstalledFileSchema = z.strictObject({
  path: z.string().min(1).max(4_096),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  entry: z.string().min(1).max(64).optional(),
});
export type RegistryInstalledFile = z.infer<typeof RegistryInstalledFileSchema>;

export const RegistryInstallRecordSchema = z
  .strictObject({
    installId: RegistryInstallIdSchema,
    installedAt: InstantSchema,
    provenance: RegistryProvenanceSchema,
    target: RegistryInstallTargetSchema,
    destination: z.string().min(1),
    /** Where it lands, one value per place: two installs with the same key would overwrite each other. */
    key: z.string().min(1).max(4_200),
    files: z.array(RegistryInstalledFileSchema),
    /** Each part's owner can remove or replace exactly what the transaction installed. */
    parts: z.array(RegistryPartReceiptSchema).max(32).optional(),
    package: RegistryPackageSchema.optional(),
    secretBindings: RegistrySecretBindingsSchema,
    /**
     * The revision of the verified registry list this install came from, written in the SAME write as the install. A
     * withdrawal recorded by an older list is lifted by it (the list named the item again), and boot finishes that if
     * the withdrawal record was not updated.
     */
    listedAtRevision: z.number().int().min(1).optional(),
    /**
     * A project skill's folder, relative to `root`, and the normalised root it was written under. Removal
     * works from these, never from the words in `destination`, so a root spelled with `/./` or a trailing
     * slash removes what was written.
     */
    root: z.string().min(1).max(4_096).optional(),
    folder: z.string().min(1).max(4_096).optional(),
    /**
     * A runtime install: the SHA-256 of the stored component in its canonical form, taken when it landed. A
     * hand edit (`fy config`) changes it even though the component still says where it came from.
     */
    componentSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .optional(),
  })
  .check(ctx => {
    const { provenance, parts, package: content } = ctx.value;
    const packaged = provenance.kind === 'tool' || provenance.kind === 'plugin';
    if (!packaged && provenance.kind !== 'mcp' && ctx.value.target.scope === 'machine')
      ctx.issues.push({ code: 'custom', message: 'only packages have machine targets', input: ctx.value });
    if (packaged ? parts === undefined || content === undefined : parts !== undefined || content !== undefined)
      ctx.issues.push({
        code: 'custom',
        message: 'package installs need both package content and part receipts; other kinds carry neither',
        input: ctx.value,
      });
    if (
      parts !== undefined &&
      content !== undefined &&
      (parts.length !== content.parts.length ||
        new Set(parts.map(receipt => receipt.part.id)).size !== parts.length ||
        parts.some(
          receipt =>
            JSON.stringify(receipt.target) !== JSON.stringify(ctx.value.target) ||
            !content.parts.some(part => part.id === receipt.part.id && part.kind === receipt.part.kind),
        ))
    )
      ctx.issues.push({ code: 'custom', message: 'part receipts must match the installed package', input: ctx.value });
  });
export type RegistryInstallRecord = z.infer<typeof RegistryInstallRecordSchema>;

export const RegistryInstallStateSchema = z.strictObject({
  schemaVersion: z.literal(REGISTRY_INSTALLS_SCHEMA_VERSION),
  installs: z.array(RegistryInstallRecordSchema),
  /** Publisher daemon id → when this machine first installed from it. */
  publishers: z.record(DaemonIdSchema, InstantSchema),
  /** Registry id → the one publisher it may be installed from. */
  pins: z.record(SharedRegistryIdSchema, DaemonIdSchema),
  /** Registry id → the highest manifest revision an install came from. */
  revisions: z.record(SharedRegistryIdSchema, z.number().int().min(1)),
});
export type RegistryInstallState = z.infer<typeof RegistryInstallStateSchema>;

export const EMPTY_REGISTRY_INSTALL_STATE: RegistryInstallState = {
  schemaVersion: REGISTRY_INSTALLS_SCHEMA_VERSION,
  installs: [],
  publishers: {},
  pins: {},
  revisions: {},
};

/** The file could not be read as this daemon writes it. Never answered as "no installs". */
export class RegistryInstallStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistryInstallStateError';
  }
}

export interface RegistryInstallStore {
  /** The state; an empty one when there is no file yet. Throws {@link RegistryInstallStateError} on a damaged file. */
  read(): Promise<RegistryInstallState>;
  write(state: RegistryInstallState): Promise<void>;
}
