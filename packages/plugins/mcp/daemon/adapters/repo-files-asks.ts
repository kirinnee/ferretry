/**
 * The agenda half of the repository-files approval (docs/repo-trust.md): ONE ask per repository and digest, raised by the daemon
 * about the ferret that was refused, so the owner sees it on the agenda and on that ferret at once. THE ASK APPROVES NOTHING: its
 * answer is never read as an approval (the approval is the route, which is passkey-guarded from a remote device); the daemon
 * closes it when the digest is approved.
 */
import { createHash } from 'node:crypto';
import {
  AskConflictError,
  AskIdSchema,
  type AsksApiV2,
  type AskSourceV2,
  RaiseKeySchema,
} from '@ferretry/core-asks/contract/v2';
import type { RepoFilesAsks } from '../lib/repo-files/service.ts';

const KEY_PREFIX = 'mcp.repo-files:';

const requestIdOf = (key: string): string =>
  `${KEY_PREFIX}${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;

/**
 * MCP's `apply`: a generic Approve or Reject of a repository-files ask (an inbox row of an older app, the command line) is REFUSED,
 * so the ask is never closed as approved while its ferret stays stopped. Every other ask of MCP's is taken as before; closing the
 * ask unanswered is no answer, and Asks does not run `apply` for it.
 */
export const MCP_ASK_SOURCE: AskSourceV2 = {
  apply: async ({ raiseKey }) =>
    raiseKey?.startsWith(KEY_PREFIX) === true
      ? {
          refused: 'Open this item to approve it: it shows every command first, and its own Approve starts the ferret.',
        }
      : 'applied',
};

export class AsksRepoFiles implements RepoFilesAsks {
  /** `asks()` is the agenda's port (Asks is a required need of this plugin; `undefined` stays a safe no-op). */
  constructor(private readonly asks: () => Pick<AsksApiV2, 'raise' | 'close' | 'find' | 'show'> | undefined) {}

  /** Whether the person still has to decide: `open`; `later` when put off (it comes back); skipped, dismissed, answered, archived or gone is `closed`; a read that fails is `undefined`. */
  async open(id: string): Promise<'open' | 'later' | 'closed' | undefined> {
    const parsed = AskIdSchema.safeParse(id);
    const asks = this.asks();
    if (!parsed.success || asks === undefined) return undefined;
    const ask = await asks.show(parsed.data).then(
      found => ({ found }),
      () => undefined,
    );
    if (ask === undefined) return undefined;
    if (ask.found === undefined || ask.found.state !== 'open') return 'closed';
    return ask.found.waiting === 'snoozed' ? 'later' : 'open';
  }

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

  async close(id: string, note: string, reason: 'approved' | 'withdrawn' = 'withdrawn'): Promise<void> {
    const parsed = AskIdSchema.safeParse(id);
    const asks = this.asks();
    if (!parsed.success || asks === undefined) return;
    await asks
      .close(parsed.data, { reason, note }, { requestId: `mcp.repo-files.close:${parsed.data}` })
      .catch(() => undefined);
  }
}
