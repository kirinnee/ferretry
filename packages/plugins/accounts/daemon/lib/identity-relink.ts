import { type ApplyingAnswer, clipAtWord, isOwner } from '@ferretry/core-asks/contract/v2';
import { identityRelinkKey, identityRelinkOfKey } from '../../contract/index.ts';
import { type ForgottenEdge, IDENTITY_KEY_PATTERN, SignInIdSchema } from '../../contract/routes/index.ts';
import type { SignInApprovalAsks } from './sign-in-approval/asks.ts';

/** The pair and forgetting a key names, when it is a whole one; undefined for anything this plugin did not raise. */
function relinkOf(
  key: string | undefined,
): { readonly signIn: ForgottenEdge['signIn']; readonly identity: string; readonly forgottenAt: string } | undefined {
  const named = identityRelinkOfKey(key);
  if (named === undefined) return undefined;
  const signIn = SignInIdSchema.safeParse(named.signIn);
  if (!signIn.success || !IDENTITY_KEY_PATTERN.test(named.identity)) return undefined;
  return { signIn: signIn.data, identity: named.identity, forgottenAt: named.forgottenAt };
}

export interface IdentityRelinkDeps {
  readonly asks: Pick<SignInApprovalAsks, 'raise'>;
  /** The ferret board the ask lands on (the owner's own most recent one); none: nothing can be asked and the link stays forgotten. */
  readonly board: () => Promise<string | undefined>;
  readonly links: { forgotten(): Promise<readonly ForgottenEdge[]> };
}

/**
 * A fresh fill would have noticed a link the owner forgot. It does not: it ASKS (docs/input-requests.md, "Where each
 * account lives"). The words name the place and the identity, never the account or a value (every ferret reads asks).
 * Every ask answer leaves it forgotten. Only the separately governed Accounts action can link it again.
 */
export class IdentityRelink {
  constructor(private readonly deps: IdentityRelinkDeps) {}

  async ask(
    held: readonly ForgottenEdge[],
    hostsOf: (signIn: ForgottenEdge['signIn']) => readonly string[],
  ): Promise<void> {
    if (held.length === 0) return;
    const board = await this.deps.board();
    if (board === undefined) return;
    for (const each of held) {
      const where = hostsOf(each.signIn)[0] ?? 'a site';
      await this.deps.asks.raise(board, {
        key: identityRelinkKey(each),
        kind: 'permission',
        subject: 'Link a saved sign-in again?',
        why: `Link ${clipAtWord(where, 60)} to '${each.identity}' again? Only if you choose Link again in Accounts.`,
        context: [
          `Site: ${where}`,
          `Browser identity: ${each.identity}`,
          'You told Ferretry to forget that this saved sign-in lives in that identity.',
          'A saved login was just filled there.',
          'It stays forgotten until you choose Link again in Accounts.',
        ].join('\n'),
        howToResolve:
          'Open Settings > Accounts, choose the account, then Link again under Where this account lives. This needs permission to change Accounts. Approve here only acknowledges this ask; it never restores the link. Reject keeps it forgotten.',
      });
    }
  }

  /**
   * The store runs this BEFORE an answer to one of this plugin's asks counts (registered once, at build). Only the owner
   * answers a sign-in ask: a lead's answer never counts, whatever it says. Generic ask answers have no secrets grant:
   * they may acknowledge, but NEVER write an Accounts edge, so applying the same answer twice changes nothing.
   */
  readonly apply = async (answer: ApplyingAnswer): Promise<'applied' | { readonly refused: string }> => {
    if (!isOwner(answer.by)) return { refused: 'Only the owner answers a sign-in approval.' };
    const named = relinkOf(answer.raiseKey);
    if (named === undefined || answer.answer.effect !== 'approve') return 'applied';
    try {
      const held = await this.deps.links.forgotten();
      if (
        !held.some(
          each =>
            each.signIn === named.signIn && each.identity === named.identity && each.forgottenAt === named.forgottenAt,
        )
      )
        return { refused: 'This forgetting is no longer current. Open Accounts to see the current link.' };
      return 'applied';
    } catch {
      return { refused: 'The forgotten link could not be checked right now; try again.' };
    }
  };
}
