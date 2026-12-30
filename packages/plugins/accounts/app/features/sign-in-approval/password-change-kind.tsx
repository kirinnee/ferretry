/**
 * ACCOUNTS' PASSWORD-CHANGE KIND (W4-1b): how a request to change a password joins the one Requests modal that Asks owns. Accounts
 * owns the card and how it is drawn and answered; Asks owns the queue, the seat, the tap and the dialog. They meet only in the shell's
 * request seam, as the grant and stop kinds do.
 *
 * - THE LIST is the daemon's own (`GET /v1/password-changes`): the open requests, never the ask's text.
 * - EVERY CARD OPENS WITH ONE LINE saying who asked, which account and which site (the shared header).
 * - ONE YES PER CHANGE: the card sends the owner's choice and nothing else. It is never a standing rule.
 */
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import type { RequestCard, RequestKind } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { PasswordChangeCard } from '../../../contract/routes/index.ts';
import { CHANGE_REQUEST_TITLE, changeFacts } from '../../lib/password-change-card.ts';
import { FERRETS_ROUTE, ferretLabel, ferretNames } from '../../lib/sign-in-request.ts';
import type { AccountsClient } from '../../shell.tsx';
import { ANSWERED_STAYS_MS } from './answer-taken.tsx';
import { answerPasswordChange, listPasswordChanges } from './password-change-api.ts';
import { PasswordChangeCardView } from './password-change-card.tsx';
import { RequestHeader } from './request-header.tsx';

type KindClient = AccountsClient & Partial<Pick<PluginClient, 'subscribe'>>;

/** The kind over one machine's client; `askPasskey` is the shell's prompt for the yes, absent where nothing can ask. */
export function passwordChangeKind(client: KindClient, askPasskey?: () => Promise<boolean>): RequestKind {
  return {
    list: async () => {
      const { cards } = await listPasswordChanges(client, { quiet: true });
      if (cards.length === 0) return [];
      const names = await client
        .call(FERRETS_ROUTE, { quiet: true })
        .then(ferretNames, () => new Map<string, string>());
      return cards.map((card): RequestCard => {
        const asker = ferretLabel(names, card.askedBy.kind === 'ferret' ? card.askedBy.ferret : undefined);
        return {
          key: card.ask,
          ask: card.ask,
          // The owner can ask for a change too: then no chat is where it was asked.
          ...(card.askedBy.kind === 'ferret' ? { from: card.askedBy.ferret } : {}),
          // The account's name, the site and two buttons: the daemon sends no password with it, old or new.
          anywhere: true,
          pending: true,
          raisedAt: card.raisedAt,
          title: CHANGE_REQUEST_TITLE,
          leaveAfterMs: ANSWERED_STAYS_MS,
          render: hooks => drawChange(client, card, asker, askPasskey, hooks),
        };
      });
    },
    subscribe: changed => client.subscribe?.(AsksChangedV2, changed) ?? (() => undefined),
  };
}

function drawChange(
  client: AccountsClient,
  card: PasswordChangeCard,
  askerName: string,
  askPasskey: (() => Promise<boolean>) | undefined,
  hooks: { readonly onDone: () => void; readonly onTaken?: (() => void) | undefined },
) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-request-card="password-change">
      <RequestHeader facts={changeFacts(card, askerName)} />
      <PasswordChangeCardView
        askPasskey={askPasskey}
        askerName={askerName}
        card={card}
        onAnswer={choice => answerPasswordChange(client, card.id, choice)}
        onDone={() => {
          // His own press was taken: the words he left in the host's message box follow it.
          hooks.onTaken?.();
          hooks.onDone();
        }}
      />
    </div>
  );
}
