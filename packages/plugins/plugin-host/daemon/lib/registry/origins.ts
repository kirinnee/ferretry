import type { ApprovalRecord, SourceFolders } from '../ports.ts';
import type { PluginHost } from '../service.ts';
import type { PluginOrigins } from './ports.ts';

export const sameOrigin = (a: unknown, b: unknown) => {
  if (a === b) return true;
  const left = canonicalJson(a),
    right = canonicalJson(b);
  return left.ok && right.ok && left.text === right.text;
};

/** Discard interrupted installs only while holding the same turn as installation and approval. */
export async function reconcilePluginOrigins(deps: {
  readonly origins: PluginOrigins;
  readonly folders: Pick<SourceFolders, 'mark'>;
  readonly approvals: ApprovalRecord;
  readonly host: Pick<PluginHost, 'mutate'>;
}): Promise<void> {
  for (const id of Object.keys(await deps.origins.all()))
    await deps.host.mutate(id, async () => {
      if ((await deps.folders.mark(id)) === undefined && (await deps.approvals.all())[id] === undefined)
        await deps.origins.delete(id);
    });
}
import { canonicalJson } from '@ferretry/std';
