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
  readonly links: { relink(signIn: ForgottenEdge['signIn'], identity: string, forgottenAt: string): Promise<boolean> };
}

/**
 * A fresh fill would have noticed a link the owner forgot. It does not: it ASKS (docs/input-requests.md, "Where each
 * account lives"). The words name the place and the identity, never the account or a value (every ferret reads asks).
 * Approve links it again; Reject, or any other answer, keeps it forgotten.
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
      const where = hostsOf(each.signIn).join(', ') || 'a site';
      await this.deps.asks.raise(board, {
        ref: { kind: 'identity-relink', signIn: each.signIn, identity: each.identity },
        entry: relinkEntry(each),
        kind: 'permission',
        subject: `Link ${where} to browser identity '${each.identity}' again?`,
        context: `You told Ferretry to forget that a saved sign-in for ${where} lives in browser identity '${each.identity}'. A saved login was just filled there. It stays forgotten until you say yes.`,
        howToResolve:
          'Approve to link it again; Reject keeps it forgotten. Nothing is signed in or changed either way.',
      });
    }
  }

  /** The owner's answer, applied before the ask closes. Approve relinks; everything else leaves the link forgotten. */
  readonly apply = async (answer: AskAnswer): Promise<'applied' | { readonly refused: string }> => {
    const named = relinkOf(answer.entry);
    if (named === undefined || answer.effect !== 'approve') return 'applied';
    try {
      await this.deps.links.relink(named.signIn, named.identity, named.forgottenAt);
      return 'applied';
    } catch {
      return { refused: 'The link could not be saved right now; try again.' };
    }
  };
}
