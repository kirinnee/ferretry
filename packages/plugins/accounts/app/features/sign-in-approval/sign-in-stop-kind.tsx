/**
 * ACCOUNTS' STOPPED-SIGN-IN KIND (W1-17): how a stopped sign-in joins the one Requests modal that Asks owns. Accounts owns the
 * card and how it is drawn and answered; Asks owns the queue, the seat, the tap and the dialog. They meet only in the shell's
 * request seam, as W1-9's grant kind does.
 *
 * - THE LIST is the daemon's own (`GET /v1/sign-in-stops`): the open requests with the machine's picture of each, never the
 *   ask's text. A change is an ask changing.
 * - EVERY CARD OPENS WITH ONE LINE saying which ferret, which account, on which site and profile (the shared header).
 * - A stop holds a window open and a ferret waiting, so it ranks with a grant (after a code, before a suggestion).
 */
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import type { RequestCard, RequestKind } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { SignInStopCard } from '../../../contract/routes/index.ts';
import { FERRETS_ROUTE, ferretLabel, ferretNames } from '../../lib/sign-in-request.ts';
import { STOP_REQUEST_TITLE, stopFacts } from '../../lib/sign-in-stop-card.ts';
import type { AccountsClient } from '../../shell.tsx';
import { RequestHeader } from './request-header.tsx';
import { answerSignInStop, listSignInStops } from './sign-in-stop-api.ts';
import { SignInStopCardView } from './sign-in-stop-card.tsx';

type KindClient = AccountsClient & Partial<Pick<PluginClient, 'subscribe'>>;

/** Level with a grant: a ferret is held up by it. */
const STOP_RANK = 0.5;

export function signInStopKind(client: KindClient): RequestKind {
  return {
    list: async () => {
      const { cards } = await listSignInStops(client, { quiet: true });
      if (cards.length === 0) return [];
      const names = await client
        .call(FERRETS_ROUTE, { quiet: true })
        .then(ferretNames, () => new Map<string, string>());
      return cards.map((card): RequestCard => {
        const ferretName = ferretLabel(names, card.ferret);
        return {
          key: card.ask,
          ask: card.ask,
          // Its picture of the window can show what was typed: the chat says "Open the request" and never draws it.
          from: card.ferret,
          pending: true,
          rank: STOP_RANK,
          raisedAt: card.raisedAt,
          title: STOP_REQUEST_TITLE,
          render: hooks => drawStop(client, card, ferretName, hooks),
        };
      });
    },
    subscribe: changed => client.subscribe?.(AsksChangedV2, changed) ?? (() => undefined),
  };
}

function drawStop(
  client: AccountsClient,
  card: SignInStopCard,
  ferretName: string,
  hooks: { readonly onDone: () => void },
) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-request-card="sign-in-stop">
      <RequestHeader facts={stopFacts(card, ferretName)} />
      <SignInStopCardView
        card={card}
        ferretName={ferretName}
        onAnswer={choice => answerSignInStop(client, card.id, choice)}
        onDone={hooks.onDone}
      />
    </div>
  );
}
