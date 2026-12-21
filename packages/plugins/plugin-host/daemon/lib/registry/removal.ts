import type { ApprovedPlugin } from '../../../contract/index.ts';
import { contentHash, type FileSet, type Sha256 } from '../files.ts';
import type { ApprovalRecord, ApprovedCopies } from '../ports.ts';
import type { PluginHost } from '../service.ts';
import type { PluginInstallFolders, PluginOrigins } from './ports.ts';
import { sameOrigin } from './origins.ts';

/** An uninstall uses the host's ordinary stop/revoke/remove road. Keep only what a failed transaction must restore. */
export async function pluginRemoval(
  id: string,
  files: FileSet | undefined,
  deps: {
    readonly folders: PluginInstallFolders;
    readonly approvals: ApprovalRecord;
    readonly copies: ApprovedCopies;
    readonly origins: PluginOrigins;
    readonly host: Pick<PluginHost, 'remove' | 'boot' | 'scan' | 'mutate' | 'discardHold'>;
    readonly sha256: Sha256;
  },
  owns: () => Promise<boolean> = async () => true,
) {
  const origin = (await deps.origins.all())[id];
  const approved = (await deps.approvals.all())[id];
  const hash = files === undefined ? undefined : await contentHash(files, deps.sha256);
  const rejected = (await deps.approvals.rejected())[id] ?? [];
  const copies = new Map<string, { files: FileSet; client?: Uint8Array; daemon?: Uint8Array }>();
  for (const hash of new Set([approved?.hash, approved?.running?.hash])) {
    if (hash === undefined) continue;
    const source = await deps.copies.read(id, hash);
    if (source === undefined) throw new Error(`${id}: an approved copy is missing; repair it before removal.`);
    const client = await deps.copies.readBuilt(id, hash, 'client');
    const daemon = await deps.copies.readBuilt(id, hash, 'daemon');
    copies.set(hash, {
      files: source,
      ...(client === undefined ? {} : { client }),
      ...(daemon === undefined ? {} : { daemon }),
    });
  }
  let touched = false;
  let sourceTaken = false;
  return {
    /** The registry wrote the removal down: only now can nothing restore the plugin, so its hold goes. */
    async committed() {
      if (touched) await deps.host.discardHold(id);
    },
    async apply() {
      if (!(await owns())) return;
      if (files !== undefined || approved !== undefined)
        await deps.host.remove(id, async () => {
          if (!(await owns())) return false;
          touched = true;
          sourceTaken = files !== undefined;
          await deps.folders.replace(id, hash, undefined);
        });
      else {
        await deps.host.mutate(id, async () => {
          if (!(await owns())) return;
          if ((await deps.folders.read(id)) !== undefined || (await deps.approvals.all())[id] !== undefined)
            throw new Error(`${id}: the plugin changed before removal; review it again.`);
          touched = true;
          await deps.origins.delete(id);
        });
      }
    },
    async rollback() {
      await deps.host.mutate(id, async () => {
        if (!touched) return;
        const current = await deps.folders.read(id);
        if (current !== undefined && (sourceTaken || (await contentHash(current, deps.sha256)) !== hash))
          throw new Error(`${id}: changed during removal; your changes were kept.`);
        const priorOrigin = (await deps.origins.all())[id];
        if (priorOrigin !== undefined && !sameOrigin(priorOrigin, origin))
          throw new Error(`${id}: registry ownership changed during removal; your changes were kept.`);
        if (origin !== undefined) await deps.origins.set(origin);
        let placed = false;
        try {
          if (current === undefined && files !== undefined)
            await deps.folders.replace(id, undefined, files, () => {
              placed = true;
            });
        } catch (error) {
          // A local writer can win the filesystem CAS even while host actions are serialized.
          // Clear a refused restore's marker, but keep provenance when only post-placement cleanup failed.
          if (!placed && priorOrigin === undefined) await deps.origins.delete(id);
          throw error;
        }
        for (const [hash, copy] of copies) {
          await deps.copies.write(id, hash, copy.files);
          if (copy.client !== undefined) await deps.copies.writeBuilt(id, hash, 'client', copy.client);
          if (copy.daemon !== undefined) await deps.copies.writeBuilt(id, hash, 'daemon', copy.daemon);
        }
        if (approved !== undefined) {
          const { running, ...record }: ApprovedPlugin = approved;
          await deps.approvals.set(id, record);
          if (running !== undefined) await deps.approvals.markRunning(id, running);
        }
        await deps.host.boot(id);
        await deps.host.scan();
        for (const hash of rejected) await deps.approvals.reject(id, hash);
        touched = false;
      });
    },
  };
}
