/**
 * The agenda half of the repository-files approval (docs/repo-trust.md): ONE ask per repository and digest, raised by the daemon
 * about the ferret that was refused, so the owner sees it on the agenda and on that ferret at once. THE ASK APPROVES NOTHING: its
 * answer is never read as an approval (the approval is the route, which is passkey-guarded from a remote device); the daemon
 * closes it when the digest is approved.
 */
import { createHash } from 'node:crypto';
import { AskConflictError, AskIdSchema, type AsksApiV2, RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import type { RepoFilesAsks } from '../lib/repo-files/service.ts';

const requestIdOf = (key: string): string =>
  `mcp.repo-files:${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;

export class AsksRepoFiles implements RepoFilesAsks {
  /** `asks()` is the agenda's port now, or `undefined` when Asks is off (nothing is raised and nothing breaks). */
  constructor(private readonly asks: () => Pick<AsksApiV2, 'raise' | 'close' | 'find'> | undefined) {}

  async raise(request: Parameters<RepoFilesAsks['raise']>[0]): Promise<string | undefined> {
    // The key a raise is filed under: a short hash, so no path or repository name rides in it.
    const asks = this.asks();
    if (asks === undefined) return undefined;
    const key = RaiseKeySchema.parse(requestIdOf(request.key));
    try {
      return await asks.raise(
        {
          kind: 'permission',
          title: request.title,
          why: request.why,
          context: request.context,
          howToResolve: request.howToResolve,
          about: { kind: 'ferret', ref: request.ferret },
          from: request.ferret,
          raisedBy: 'daemon',
        },
        { requestId: requestIdOf(request.key), raiseKey: key },
      );
    } catch (error) {
      // The same key raised again is the same ask: find it instead of raising a second.
      if (!(error instanceof AskConflictError)) return undefined;
      const found = await asks.find({ key, state: ['open'], limit: 1 }).catch(() => undefined);
      return found?.rows[0]?.id;
    }
  }

  async close(id: string, note: string): Promise<void> {
    const parsed = AskIdSchema.safeParse(id);
    const asks = this.asks();
    if (!parsed.success || asks === undefined) return;
    await asks
      .close(parsed.data, { reason: 'withdrawn', note }, { requestId: `mcp.repo-files.close:${parsed.data}` })
      .catch(() => undefined);
  }
}
