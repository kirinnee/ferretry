/**
 * VAULT'S REQUEST KIND: how this machine's input cards (a code, a password, a value a ferret asked for) join the one
 * Requests modal that Asks owns. Vault owns the cards and how each is drawn and answered; Asks owns the queue, the seat,
 * the tap and the dialog (`@ferretry/core-asks` app, `features/requests`). The two meet only in the shell's request seam.
 *
 * - THE LIST is the machine's own (`GET /v1/input-requests`, a quiet read), and a change is an ask changing.
 * - A CODE shows first (rank 0): it expires in seconds. Everything else is rank 1; the host puts the newest first.
 * - A STALE CARD (raised over a minute ago) is observed by the daemon the moment it opens (`observe`).
 * - NOTHING SECRET is read or kept here: a card is facts and prompts, and the value is typed into `InputCard`, which
 *   sends it and forgets it.
 *
 * The client is the shell's BACKGROUND client for this machine: it never raises a passkey prompt by itself.
 */
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { type BackgroundViewProps, type RequestCard, type RequestKind, useRegisterRequestKind } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useMemo } from 'react';
import type { InputRequest } from '../../../contract/index.ts';
import { listAllInputRequests, observeInput } from '../../lib/input-api.ts';
import { asksCode, titleWords } from '../../lib/input-card.ts';
import type { VaultClient } from '../../shell.tsx';
import { readFerretNames } from '../../lib/ferret-names.ts';
import { InputCard } from './input-card.tsx';

/** A card older than this was observed a while ago: opening it reads the request again at once. */
export const STALE_CARD_MS = 60_000;

/** How long after an ask announcement the list is read once more: the request is held a little after the ask is raised. */
const FOLLOW_UP_READS_MS = [1_500, 5_000] as const;

/** One input request as a card of the Requests modal. */
export function inputCard(client: VaultClient, request: InputRequest, agentName?: string): RequestCard {
  return {
    key: request.id,
    ask: request.agendaItemId,
    pending: request.state === 'pending',
    rank: asksCode(request) ? 0 : 1,
    raisedAt: request.raisedAt,
    title: titleWords(request, agentName ?? 'The ferret'),
    staleAfterMs: STALE_CARD_MS,
    observe: () => observeInput(client, request),
    render: ({ onDone, onRefresh }) => (
      <InputCard
        {...(agentName === undefined ? {} : { agentName })}
        client={client}
        embedded
        onDone={onDone}
        onRefresh={onRefresh}
        request={request}
      />
    ),
  };
}

/** The kind over one machine's client. */
export function inputRequestKind(client: VaultClient & Partial<Pick<PluginClient, 'subscribe'>>): RequestKind {
  return {
    list: async () => {
      const listed = await listAllInputRequests(client);
      // A card is named by its ferret when the list of ferrets can be read: "Tal signs in", never a guess.
      const names = listed.some(each => each.kind === 'open')
        ? await readFerretNames(client)
        : new Map<string, string>();
      return listed.flatMap(each =>
        each.kind === 'open' ? [inputCard(client, each.request, names.get(each.request.sessionId))] : [],
      );
    },
    subscribe: changed => {
      // The ask is raised (and announced) a moment BEFORE the machine holds the request it stands for, so the read the
      // announcement starts can still miss it, and no second announcement follows: read again twice after each one.
      const later = new Set<ReturnType<typeof setTimeout>>();
      const stop = client.subscribe?.(AsksChangedV2, () => {
        changed();
        for (const wait of FOLLOW_UP_READS_MS) {
          const timer = setTimeout(() => {
            later.delete(timer);
            changed();
          }, wait);
          later.add(timer);
        }
      });
      return () => {
        stop?.();
        for (const timer of later) clearTimeout(timer);
        later.clear();
      };
    },
  };
}

/** Mounted once per paired machine (`shell.background`): gives that machine's input cards to the Requests modal. Draws nothing. */
export function InputRequestSource({ daemon, client }: BackgroundViewProps) {
  const kind = useMemo(() => inputRequestKind(client), [client]);
  useRegisterRequestKind(daemon, 'vault.input', kind);
  return null;
}
