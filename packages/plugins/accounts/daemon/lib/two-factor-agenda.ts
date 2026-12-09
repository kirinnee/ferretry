import type { AskId } from '@ferretry/core-asks/contract/v2';
import { signInApprovalKey } from '../../contract/index.ts';
import type { SignInApprovalAsks } from './sign-in-approval/asks.ts';
import type { TwoFactorSeedAgendaPort, TwoFactorSeedCard } from './two-factor-seeds.ts';

/**
 * A staged 2FA seed's card on the owner's agenda (docs/secrets.md, "2FA keys"). Every word is the daemon's: which
 * account, who asked, from where and when. The card saves nothing by itself: its Allow runs the `add-2fa-key` passkey
 * ceremony bound to the stage and then the commit, and an agenda answer is refused (S101).
 *
 * The key names the stage alone: the account's handle is often its label and username, and every ferret reads the
 * agenda (`accounts.two-factor-seed:<stage>`).
 */
export class TwoFactorSeedAgendaAdapter implements TwoFactorSeedAgendaPort {
  constructor(private readonly asks: SignInApprovalAsks) {}

  async raise(sessionId: string, card: TwoFactorSeedCard): Promise<AskId> {
    const raised = await this.asks.raise(sessionId, {
      key: signInApprovalKey({ kind: 'two-factor-seed', stage: card.stage }),
      kind: 'permission',
      subject: card.subject,
      why: card.why,
      context: card.context,
      howToResolve:
        'Allow on this item in the Ferretry app, then confirm with your passkey; Deny drops it. Nothing is saved without your passkey.',
    });
    // The seed service treats a card that cannot be raised as no card: it throws, as the store's own refusal did.
    if (!raised.ok) throw new Error(raised.message);
    return raised.id as AskId;
  }

  async close(_sessionId: string, id: AskId, note: string): Promise<void> {
    await this.asks.close(id, 'withdrawn', note);
  }
}
