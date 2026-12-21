import { z } from 'zod';
import { canonicalJson } from '@ferretry/std';
import type {
  RegistryPart,
  RegistryPartProvider,
  RegistryPartReceipt,
  RegistryApprovedPart,
} from '@ferretry/plugin-registry/contract';
import { PluginHostIdSchema, ClientHashSchema, RegistryPluginOriginSchema } from '../../../contract/index.ts';
import { contentHash } from '../files.ts';
import type { ApprovalRecord, ApprovedCopies } from '../ports.ts';
import type { PluginHost } from '../service.ts';
import { checkedPluginPackage, pluginPackageReview, refusePlugin, type PackageChecks } from './package.ts';
import type { PluginInstallFolders, PluginOrigins } from './ports.ts';
import { pluginRemoval } from './removal.ts';
import { sameOrigin } from './origins.ts';

const Receipt = z.strictObject({
  id: PluginHostIdSchema,
  hash: ClientHashSchema,
  owner: z.string().max(4096),
  origin: RegistryPluginOriginSchema,
});
const ownerOf = (part: RegistryPart, target: RegistryPartReceipt['target']) => {
  const encoded = canonicalJson({ id: part.id, kind: part.kind, target });
  if (!encoded.ok) return refusePlugin('This plugin has no canonical owner.');
  return encoded.text;
};

export interface PluginProviderDeps extends PackageChecks {
  readonly source?: RegistryPartProvider['source'];
  readonly folders: PluginInstallFolders;
  readonly approvals: ApprovalRecord;
  readonly copies: ApprovedCopies;
  readonly origins: PluginOrigins;
  readonly host: Pick<PluginHost, 'remove' | 'boot' | 'scan' | 'mutate' | 'hold' | 'discardHold'>;
}

/** Installs only editable source. A signature and a registry passkey never approve or execute the plugin. */
export function pluginPartProvider(deps: PluginProviderDeps) {
  let readApproved: () => Promise<readonly RegistryApprovedPart[]> = async () => [];
  const checked = async (part: RegistryPart) => {
    if (part.kind !== 'plugin') return refusePlugin('This registry part is not a code plugin.');
    return await checkedPluginPackage(part.payload, deps);
  };
  const hashOf = async (files: Awaited<ReturnType<PluginInstallFolders['read']>>) =>
    files === undefined ? undefined : await contentHash(files, deps.sha256);
  const snapshot = async (id: string) => {
    const read = await deps.folders.read(id);
    return read === undefined ? undefined : new Map([...read].map(([path, bytes]) => [path, new Uint8Array(bytes)]));
  };
  const previousOf = (receipt: RegistryPartReceipt, id: string) => {
    const record = Receipt.parse(receipt.state);
    if (
      receipt.part.kind !== 'plugin' ||
      receipt.target.scope !== 'machine' ||
      record.id !== id ||
      record.owner !== ownerOf(receipt.part, receipt.target)
    )
      return refusePlugin('This registry receipt does not own this plugin folder.');
    return record;
  };
  const provider: RegistryPartProvider = {
    kind: 'plugin',
    async source(id) {
      if (deps.source === undefined) return refusePlugin('Approved plugin sources are unavailable.');
      return await deps.source(id);
    },
    approvedReader(read) {
      readApproved = read;
    },
    async check(part) {
      await checked(part);
    },
    async hold(receipt, reason) {
      const { id } = previousOf(receipt, Receipt.parse(receipt.state).id);
      await deps.host.hold(id, reason);
    },
    async status(receipt) {
      const record = previousOf(receipt, Receipt.parse(receipt.state).id);
      return sameOrigin(record.origin, (await deps.origins.all())[record.id]) ? undefined : 'removed';
    },
    async prepare({ part, target, previous, replaceEdited }) {
      if (target.scope !== 'machine') return refusePlugin('Code plugins install on the whole machine.');
      const next = await checked(part);
      const old = previous === undefined ? undefined : previousOf(previous, next.pkg.id);
      const originBefore = (await deps.origins.all())[next.pkg.id];
      if (old !== undefined && !sameOrigin(old.origin, originBefore))
        return refusePlugin('This registry receipt does not own this plugin folder.');
      const approved = (await deps.approvals.all())[next.pkg.id];
      if (old === undefined && approved !== undefined)
        return refusePlugin(`You already have a plugin called ${next.pkg.id}. Remove it first.`);
      if (old !== undefined && approved !== undefined && next.manifest.whatChanged === undefined)
        return refusePlugin('Every update of an approved plugin needs whatChanged.');
      if (previous !== undefined) {
        const prior = await checked(previous.part);
        if (prior.pkg.id !== next.pkg.id) return refusePlugin('A plugin update cannot change its id.');
        if (prior.hash !== old?.hash) return refusePlugin('This plugin receipt no longer matches its source files.');
      }
      const before = await snapshot(next.pkg.id);
      const beforeHash = await hashOf(before);
      if (
        old === undefined &&
        before !== undefined &&
        (beforeHash !== next.hash || before.size !== next.files.size || originBefore === undefined)
      )
        return refusePlugin(`${next.pkg.id}: this folder already belongs to another plugin. Nothing was written.`);
      if (old !== undefined && beforeHash !== old.hash && beforeHash !== next.hash && replaceEdited !== true)
        return refusePlugin(
          `${next.pkg.id}: edited on this machine. Review again and choose Replace my edits to replace this folder.`,
        );
      let attempted = false;
      let appliedOrigin: z.infer<typeof RegistryPluginOriginSchema> | undefined;
      const stillOwned = async () => {
        if (!sameOrigin(appliedOrigin, (await deps.origins.all())[next.pkg.id]))
          return refusePlugin(`${next.pkg.id}: ownership changed before rollback; your changes were kept.`);
      };
      return {
        view: {
          requiresPasskey: true,
          trustedSourceOnly: true,
          destination: `plugins:${next.pkg.id}`,
          fingerprint: beforeHash ?? 'absent',
          review: [
            ...(await pluginPackageReview(next.pkg, next.files, deps.sha256, next.manifest.loadsCodeAtRunTime)),
            { label: 'Where it hooks in', text: next.manifest.hookPoints.join('\n') || 'none', document: false },
            {
              label: 'After installation',
              text: 'Waiting for approval. Read this plugin in Settings › Plugins and approve it with your passkey before it can run.',
              document: false,
            },
          ],
          warnings: [
            {
              code: 'code-plugin',
              text: 'This plugin is code that runs with this machine’s full rights, including access to your files and secret store. Installation does not approve it.',
            },
          ],
          placeholders: [],
        },
        async apply({ provenance }) {
          if (provenance.source !== 'registry')
            return refusePlugin('Code plugins require a signed registry you trust.');
          return await deps.host.mutate(next.pkg.id, async () => {
            if (old === undefined && (await deps.approvals.all())[next.pkg.id] !== undefined)
              return refusePlugin(`You already have a plugin called ${next.pkg.id}. Remove it first.`);
            if (!sameOrigin((await deps.origins.all())[next.pkg.id], originBefore))
              return refusePlugin('This registry receipt does not own this plugin folder.');
            if (old === undefined && beforeHash === next.hash) {
              const current = await snapshot(next.pkg.id);
              if (current?.size !== next.files.size || (await hashOf(current)) !== next.hash)
                return refusePlugin(`${next.pkg.id}: the plugin changed after review. Review it again.`);
            }
            const origin = RegistryPluginOriginSchema.parse({
              id: next.pkg.id,
              publisher: provenance.publisherName,
              item: provenance.itemId,
              version: provenance.version,
              digest: provenance.digest,
            });
            if (old === undefined && originBefore !== undefined && !sameOrigin(origin, originBefore))
              return refusePlugin('This interrupted install belongs to a different registry item.');
            await deps.origins.set(origin);
            appliedOrigin = origin;
            attempted = true;
            // A crash can land the whole source folder before the ledger commits. An exact retry adopts it without
            // overwriting any bytes; every extra, missing or edited file still follows the ordinary conflict rules.
            if (beforeHash !== next.hash) await deps.folders.replace(next.pkg.id, beforeHash, next.files);
            await deps.host.scan();
            return Receipt.parse({ id: next.pkg.id, hash: next.hash, owner: ownerOf(part, target), origin });
          });
        },
        async rollback() {
          if (!attempted) return;
          if (before === undefined) {
            await deps.host.remove(next.pkg.id, async () => {
              await stillOwned();
              const now = await hashOf(await deps.folders.read(next.pkg.id));
              if (now !== undefined && now !== next.hash)
                return refusePlugin(`${next.pkg.id}: changed again before rollback; your changes were kept.`);
              if (now === undefined && (await deps.approvals.all())[next.pkg.id] === undefined) {
                await deps.origins.delete(next.pkg.id);
                return false;
              }
              await deps.folders.replace(next.pkg.id, now, undefined);
            });
          } else
            await deps.host.mutate(next.pkg.id, async () => {
              await stillOwned();
              const now = await hashOf(await deps.folders.read(next.pkg.id));
              if (now === next.hash && now !== beforeHash) await deps.folders.replace(next.pkg.id, next.hash, before);
              else if (now !== beforeHash)
                return refusePlugin(`${next.pkg.id}: changed again before rollback; your changes were kept.`);
              if (originBefore === undefined) await deps.origins.delete(next.pkg.id);
              else await deps.origins.set(originBefore);
            });
          await deps.host.scan();
          attempted = false;
        },
      };
    },
    async prepareRemove(receipt) {
      const pkg = await checked(receipt.part);
      const record = previousOf(receipt, pkg.pkg.id);
      if (record.hash !== pkg.hash) return refusePlugin('This plugin receipt no longer matches its source files.');
      if (!sameOrigin(record.origin, (await deps.origins.all())[record.id]))
        return { apply: async () => {}, rollback: async () => {} };
      const before = await snapshot(record.id);
      const beforeHash = await hashOf(before);
      if (before !== undefined && (await hashOf(before)) !== record.hash)
        return refusePlugin(`${record.id}: this plugin was edited locally; removal would erase your changes.`);
      const removal = await pluginRemoval(record.id, before, deps, async () =>
        sameOrigin(record.origin, (await deps.origins.all())[record.id]),
      );
      return {
        async apply() {
          if (!sameOrigin(record.origin, (await deps.origins.all())[record.id])) return;
          if ((await hashOf(await deps.folders.read(record.id))) !== beforeHash)
            return refusePlugin(`${record.id}: the plugin changed before removal.`);
          await removal.apply();
        },
        rollback: removal.rollback,
        committed: removal.committed,
      };
    },
  };
  return {
    provider,
    installed: async (id: string) =>
      (await readApproved()).find(
        entry => entry.part.kind === 'plugin' && (entry.part.payload as { id?: unknown } | null)?.id === id,
      ),
  };
}
