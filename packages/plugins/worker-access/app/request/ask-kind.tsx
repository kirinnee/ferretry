/**
 * THE KIND OF REQUEST THIS PLUGIN OWNS: a ferret asks whether it may run commands on a worker computer. The list is the daemon's own, and a
 * change of it is an event of this plugin. The card has no field and shows no value, so it stands whole in a chat and on an item too.
 */
import { type BackgroundViewProps, type RequestCard, type RequestKind, useRegisterRequestKind } from '@ferretry/app';
import { useMemo } from 'react';
import { allowsDoing, calledOf, type GrantRow, type OpenAsk, WorkerAccessChanged } from '../../contract/index.ts';
import { browserPasskeys, type YesPasskeyPorts } from '../lib/kept-passkey.ts';
import { sayYes, sentenceOf, type WorkerAccessClient, workerAccessApi } from '../lib/yes.ts';
import { AskCard } from './ask-card.tsx';

const ANSWERED_STAYS_MS = 4_000;
/** A browser says the same when the prompt was closed, when its time ran out, and when this device does not have the passkey. */
const NOT_USED =
  'The passkey was not used, so nothing is allowed. Try again, or answer on the device that has the passkey named “Ferretry, worker computers”.';

/** What the same ferret may do there now and a yes to this card takes away at once, for the yes allows what the card says and no more. */
const endsWith = ({ ferret, worker }: OpenAsk, grants: readonly GrantRow[]): GrantRow['allows'] =>
  (grants.find(grant => grant.ferret === ferret && grant.worker === worker.id)?.allows ?? []).filter(
    each => !worker.can.includes(each),
  );

export function workerAskKind(
  client: WorkerAccessClient,
  passkeys: () => YesPasskeyPorts = browserPasskeys,
): RequestKind {
  const api = workerAccessApi(client);
  return {
    list: async () => {
      const { asks, grants } = await api.view({ quiet: true });
      return asks.map((ask): RequestCard => {
        const ends = endsWith(ask, grants);
        return {
          key: ask.ask,
          ask: ask.ask,
          from: ask.ferret,
          anywhere: true,
          pending: true,
          raisedAt: new Date(ask.askedAt).toISOString(),
          // Other words on the card are another thing to say yes to: its buttons wait again.
          version: JSON.stringify([ask.worker, ask.connected, ends]),
          title: `${ask.ferretName} wants to ${allowsDoing(ask.worker.can)} on ${calledOf(ask.worker)}`,
          leaveAfterMs: ANSWERED_STAYS_MS,
          staysForAnswer: true,
          render: hooks => (
            <AskCard
              ask={ask}
              ends={ends}
              hooks={hooks}
              onNo={async () => await api.answer({ params: { ask: ask.ask }, body: { say: 'no' } })}
              onYes={async minutes => {
                const mine = passkeys();
                try {
                  return await sayYes(client, mine, ask, minutes);
                } catch (cause) {
                  throw new Error(sentenceOf(cause, mine.origin, NOT_USED));
                }
              }}
            />
          ),
        };
      });
    },
    subscribe: changed => client.subscribe?.(WorkerAccessChanged, changed) ?? (() => undefined),
  };
}

/** Mounted once per paired machine: gives its questions to the one Requests window. Draws nothing. */
export function WorkerAskSource({ daemon, client }: BackgroundViewProps) {
  const kind = useMemo(() => workerAskKind(client), [client]);
  useRegisterRequestKind(daemon, 'worker-access.ask', kind, 'POST /v1/worker-access/asks/:ask/answer');
  return null;
}
