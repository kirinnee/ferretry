import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';

/** The existing Ferrets reads own both facts: canonical current folder and a finished, still-managed worktree record. */
export function fyRmFolder(
  ferrets: Pick<FerretsApi, 'workFolder' | 'managedWorktrees'>,
): (ferret: string) => Promise<string | undefined> {
  return async ferret => {
    const folder = await ferrets.workFolder(ferret as FerretId).catch(() => undefined);
    if (folder === undefined) return undefined;
    const worktrees = await ferrets.managedWorktrees?.().catch(() => undefined);
    return worktrees?.some(
      row =>
        row.path === folder.folder &&
        row.origin !== 'adopted' &&
        row.removedAt === undefined &&
        row.unresolved === undefined,
    ) === true
      ? folder.folder
      : undefined;
  };
}

/** The live ferrets THIS machine holds: a row with `machine` set belongs to a linked host, whatever paths it shares with ours. */
export function localLiveFerrets(ferrets: Pick<FerretsApi, 'list'>): () => Promise<readonly string[]> {
  return async () =>
    (await ferrets.list({ live: true })).filter(ferret => ferret.machine === undefined).map(ferret => ferret.id);
}
