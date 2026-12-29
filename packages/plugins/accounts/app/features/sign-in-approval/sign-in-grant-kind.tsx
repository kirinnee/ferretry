/**
 * ACCOUNTS' JUST-IN-TIME GRANT KIND (W1-9): how a ferret's request to sign in joins the one Requests modal that Asks owns.
 * Accounts owns the card and how it is drawn and answered; Asks owns the queue, the seat, the tap and the dialog. They meet
 * only in the shell's request seam, as W0-3's sign-in kind does.
 *
 * - THE LIST is the daemon's own (`GET /v1/sign-in-grants`): the open grant cards with the revision of each, never the
 *   ask's text. A change is an ask changing.
 * - EVERY CARD OPENS WITH ONE LINE saying which ferret wants which account, on which site and profile (the shared header).
 * - THE YES sends the ask, the revision and the sign-ins this card SHOWED. A card that moved answers `changed`, and the
 *   card is read again rather than granted on.
 * - A grant waits on a ferret that is blocked, so it comes after a code (rank 0) and before a suggestion (rank 1).
 *
 * The client is the shell's BACKGROUND client for this machine: it never raises a passkey prompt by itself. At strength
 * `passkey` the card asks the shell's one prompt right after the yes, before anything is sent.
 */
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import type { RequestCard, RequestKind } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { SignInGrantCard } from '../../../contract/routes/index.ts';
import { FERRETS_ROUTE, ferretLabel, ferretNames } from '../../lib/sign-in-request.ts';
import { RequestHeader } from './request-header.tsx';
import { GRANT_REQUEST_TITLE, grantFacts } from '../../lib/sign-in-grant-card.ts';
import type { AccountsClient } from '../../shell.tsx';
import { answerSignInGrant, listSignInGrants } from './sign-in-grant-api.ts';
import { ANSWERED_STAYS_MS } from './answer-taken.tsx';
import { SignInGrantCardView } from './sign-in-grant-card.tsx';

type KindClient = AccountsClient & Partial<Pick<PluginClient, 'subscribe'>>;

/** A grant can wait while the owner finishes something else, but a ferret is held up by it: after a code, before a suggestion. */
const GRANT_RANK = 0.5;

/** The kind over one machine's client; `askPasskey` is the shell's prompt for the grant act, absent where nothing can ask. */
export function signInGrantKind(client: KindClient, askPasskey?: () => Promise<boolean>): RequestKind {
  return {
    list: async () => {
      const { cards } = await listSignInGrants(client, { quiet: true });
      if (cards.length === 0) return [];
      // Names are read quietly: a machine that refuses them leaves the callsign, never the card.
      const names = await client
        .call(FERRETS_ROUTE, { quiet: true })
        .then(ferretNames, () => new Map<string, string>());
      return cards.map((card): RequestCard => {
        const ferretName = ferretLabel(names, card.ferret);
        return {
          key: card.ask,
          ask: card.ask,
          from: card.ferret,
          // A sign-in page's picture can show a name or a code, so a card with one stands in the window only. Else it is words and two buttons.
          ...(card.forms.length === 0 ? { anywhere: true as const } : {}),
          // Another revision is another thing to say yes to: its buttons wait again.
          version: String(card.revision),
          pending: true,
          rank: GRANT_RANK,
          raisedAt: card.raisedAt,
          title: GRANT_REQUEST_TITLE,
          leaveAfterMs: ANSWERED_STAYS_MS,
          render: hooks => drawGrant(client, card, ferretName, askPasskey, hooks),
        };
      });
    },
    subscribe: changed => client.subscribe?.(AsksChangedV2, changed) ?? (() => undefined),
  };
}

function drawGrant(
  client: AccountsClient,
  card: SignInGrantCard,
  ferretName: string,
  askPasskey: (() => Promise<boolean>) | undefined,
  hooks: { readonly onDone: () => void; readonly onRefresh: () => void },
) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-request-card="sign-in-grant">
      <RequestHeader facts={grantFacts(card, ferretName)} />
      <SignInGrantCardView
        card={card}
        ferretName={ferretName}
        askPasskey={askPasskey}
        onAnswer={yes =>
          answerSignInGrant(client, {
            ferret: card.ferret,
            profile: card.profile,
            root: card.root,
            ask: card.ask,
            revision: card.revision,
            covers: card.steps.map(step => step.signIn),
            yes,
          })
        }
        onDone={hooks.onDone}
        onRefresh={hooks.onRefresh}
      />
    </div>
  );
}
