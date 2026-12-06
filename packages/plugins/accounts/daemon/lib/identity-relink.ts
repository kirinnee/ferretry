import type { AskAnswer } from '@ferretry/core-asks/contract';
import { type ForgottenEdge, IDENTITY_KEY_PATTERN, SignInIdSchema } from '../../contract/routes/index.ts';
import type { SignInApprovalAsks } from './sign-in-approval/asks.ts';

const PREFIX = 'identity-relink:';

/** One forgetting is one ask: the entry names the pair and WHEN it was forgotten, so a later forget asks again. */
const relinkEntry = (held: ForgottenEdge): string => `${PREFIX}${held.signIn}:${held.identity}:${held.forgottenAt}`;

/** The pair and forgetting an entry names; undefined for anything this source did not write. */
function relinkOf(
  entry: string,
): { readonly signIn: ForgottenEdge['signIn']; readonly identity: string; readonly forgottenAt: string } | undefined {
  if (!entry.startsWith(PREFIX)) return undefined;
  const [signIn, identity, ...rest] = entry.slice(PREFIX.length).split(':');
  const signInId = SignInIdSchema.safeParse(signIn);
  if (!signInId.success || identity === undefined || !IDENTITY_KEY_PATTERN.test(identity) || rest.length === 0)
    return undefined;
  return { signIn: signInId.data, identity, forgottenAt: rest.join(':') };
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
      const subjectHost = where.length > 120 ? `${where.slice(0, 119)}…` : where;
      await this.deps.asks.raise(board, {
        ref: { kind: 'identity-relink', signIn: each.signIn, identity: each.identity },
        entry: relinkEntry(each),
        kind: 'permission',
        subject: `Link ${subjectHost} to browser identity '${each.identity}' again?`,
        context: `You told Ferretry to forget that a saved sign-in for ${where} lives in browser identity '${each.identity}'. A saved login was just filled there. It stays forgotten until you choose Link again in Accounts.`,
        howToResolve:
          'Open Settings > Accounts, choose the account, then Link again under Where this account lives. This needs permission to change Accounts. Approve here only acknowledges this ask; it never restores the link. Reject keeps it forgotten.',
      });
    }
  }

  /** Generic ask answers have no secrets grant. They may acknowledge, but NEVER write an Accounts edge. */
  readonly apply = async (answer: AskAnswer): Promise<'applied' | { readonly refused: string }> => {
    const named = relinkOf(answer.entry);
    if (named === undefined || answer.effect !== 'approve') return 'applied';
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
