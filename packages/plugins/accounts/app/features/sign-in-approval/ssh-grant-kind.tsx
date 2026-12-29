/**
 * ACCOUNTS' SSH KEY REQUEST KIND (W3-3b): how a ferret's request to use an SSH key (Ask first) joins the one Requests modal that
 * Asks owns, beside the sign-in grant. The list is the daemon's own (`GET /v1/ssh-grants`: each open card with the revision of
 * it), never the ask's text; the yes sends the ask and the revision this card SHOWED, so a card that moved answers `changed` and
 * grants nothing. It comes after a code and with the other grants (rank 0.5): a ferret is held up by it.
 */
import { ActionRow, Button } from '@ferretry/app/ui';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { RequestButtons, type RequestCard, type RequestKind } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useState } from 'react';
import type { SshGrantCardView } from '../../../contract/routes/index.ts';
import { FERRETS_ROUTE, ferretLabel, ferretNames } from '../../lib/sign-in-request.ts';
import {
  SSH_NO,
  SSH_REQUEST_TITLE,
  SSH_YES,
  sshAnswerOutcome,
  sshFacts,
  sshLead,
  sshScope,
} from '../../lib/ssh-grant-card.ts';
import type { AccountsClient } from '../../shell.tsx';
import { answerSshGrant, listSshGrants } from '../accounts/accounts-api.ts';
import { ANSWERED_STAYS_MS, AnswerNotice, AnswerTaken } from './answer-taken.tsx';
import { RequestHeader } from './request-header.tsx';

type KindClient = AccountsClient & Partial<Pick<PluginClient, 'subscribe'>>;

const SSH_RANK = 0.5;

export function sshGrantKind(client: KindClient): RequestKind {
  return {
    list: async () => {
      const { cards } = await listSshGrants(client, { quiet: true });
      if (cards.length === 0) return [];
      const names = await client
        .call(FERRETS_ROUTE, { quiet: true })
        .then(ferretNames, () => new Map<string, string>());
      return cards.map((card): RequestCard => {
        const ferretName = ferretLabel(names, card.ferret);
        return {
          key: card.ask,
          ask: card.ask,
          from: card.ferret,
          // A server's name and two buttons: no field, and never the key.
          anywhere: true,
          version: String(card.revision),
          pending: true,
          rank: SSH_RANK,
          raisedAt: card.raisedAt,
          title: SSH_REQUEST_TITLE,
          leaveAfterMs: ANSWERED_STAYS_MS,
          render: hooks => (
            <div className="flex min-w-0 flex-col gap-3" data-request-card="ssh-grant">
              <RequestHeader facts={sshFacts(card, ferretName)} />
              <SshGrantCard
                card={card}
                ferretName={ferretName}
                onAnswer={yes => answerSshGrant(client, { ask: card.ask, revision: card.revision, yes })}
                onDone={hooks.onDone}
                onRefresh={hooks.onRefresh}
              />
            </div>
          ),
        };
      });
    },
    subscribe: changed => client.subscribe?.(AsksChangedV2, changed) ?? (() => undefined),
  };
}

interface CardProps {
  readonly card: SshGrantCardView;
  readonly ferretName: string;
  readonly onAnswer: (yes: boolean) => Promise<Parameters<typeof sshAnswerOutcome>[0]>;
  readonly onDone: () => void;
  readonly onRefresh: () => void;
}

export function SshGrantCard({ card, ferretName, onAnswer, onDone, onRefresh }: CardProps) {
  const [sending, setSending] = useState<'yes' | 'no' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** What came of the answer that was taken: from then on the card has nothing to press. */
  const [taken, setTaken] = useState<string | null>(null);
  const answer = async (yes: boolean): Promise<void> => {
    if (sending !== null || taken !== null) return;
    setSending(yes ? 'yes' : 'no');
    setNotice(null);
    try {
      const outcome = sshAnswerOutcome(await onAnswer(yes));
      if (outcome.done) {
        setTaken(outcome.words);
        onDone();
      } else {
        setNotice(outcome.words);
        onRefresh();
      }
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(null);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-3" data-ssh-grant={card.ask}>
      <p className="m-0 min-w-0 break-words text-ui text-fg" data-ssh-grant-lead="">
        {sshLead(card, ferretName)}
      </p>
      <p className="m-0 min-w-0 break-words text-cell text-muted" data-ssh-grant-scope="">
        {sshScope(card, ferretName)}
      </p>
      {taken === null ? (
        <RequestButtons says={notice === null ? null : <AnswerNotice words={notice} />}>
          {look => (
            <ActionRow
              secondary={
                <Button
                  busy={sending === 'no'}
                  busyLabel="Sending…"
                  data-ssh-grant-no=""
                  data-request-at-once=""
                  disabled={sending === 'yes'}
                  onClick={() => void answer(false)}
                  type="button"
                >
                  {SSH_NO}
                </Button>
              }
              primary={
                look ?? (
                  <Button
                    busy={sending === 'yes'}
                    busyLabel="Sending…"
                    data-ssh-grant-yes=""
                    disabled={sending === 'no'}
                    onClick={() => void answer(true)}
                    type="button"
                    variant="primary"
                  >
                    {SSH_YES}
                  </Button>
                )
              }
            />
          )}
        </RequestButtons>
      ) : (
        <AnswerTaken words={taken} />
      )}
    </div>
  );
}
