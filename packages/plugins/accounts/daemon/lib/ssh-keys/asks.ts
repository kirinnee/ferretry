/** The ask side of {@link SshGrants}: one standing task per (ferret, server, generation), answered only through the owner route. */
import { AskIdSchema, type AsksApiV2, type CloseReason } from '@ferretry/core-asks/contract/v2';
import type { SignInApprovalAsks } from '../sign-in-approval/asks.ts';
import type { SshGrantAsksPort, SshGrantCard } from './grants.ts';

export class SshGrantAsksAdapter implements SshGrantAsksPort {
  constructor(
    private readonly asks: SignInApprovalAsks,
    private readonly reads: Pick<AsksApiV2, 'show' | 'closeIfRevision'>,
  ) {}

  async raise(ferret: string, card: SshGrantCard) {
    const raised = await this.asks.raise(ferret, {
      key: card.key,
      kind: 'task',
      standing: true,
      ferretDoes: card.ferretDoes,
      why: card.why,
      context: card.context,
      howToResolve: card.howToResolve,
    });
    return raised.ok ? { ok: true as const, id: raised.id } : raised;
  }

  async close(id: string, reason: CloseReason, note: string): Promise<void> {
    await this.asks.close(id, reason, note);
  }

  async closeIfRevision(id: string, revision: number, reason: CloseReason, note: string): Promise<boolean> {
    const parsed = AskIdSchema.safeParse(id);
    if (!parsed.success) return false;
    return await this.reads
      .closeIfRevision(
        parsed.data,
        revision,
        { reason, note },
        { requestId: `accounts.close-if:${parsed.data}:${String(revision)}:${reason}` },
      )
      .then(
        result => result.consumed,
        () => false,
      );
  }

  async read(id: string): Promise<{ readonly revision: number; readonly raisedAt: string } | undefined> {
    const parsed = AskIdSchema.safeParse(id);
    if (!parsed.success) return undefined;
    const full = await this.reads.show(parsed.data).catch(() => undefined);
    return full?.state === 'open' ? { revision: full.version, raisedAt: full.at } : undefined;
  }
}
