/**
 * VAULT'S REQUEST KIND: how this machine's input cards (a code, a password, a value a ferret asked for) join the one
 * Requests modal that Asks owns. Vault owns the cards and how each is drawn and answered; Asks owns the queue, the seat,
 * the tap and the dialog (`@ferretry/core-asks` app, `features/requests`). The two meet only in the shell's request seam.
 *
 * - THE LIST is the machine's own (`GET /v1/input-requests`, a quiet read), and a change is an ask changing.
 * - A CODE says when it runs out: it waits its turn like every card, and the window says how long it has left.
 * - A STALE CARD (raised over a minute ago) is observed by the daemon the moment it opens (`observe`).
 * - NOTHING SECRET is read or kept here: a card is facts and prompts, and the value is typed into `InputCard`, which
 *   sends it and forgets it.
 *
 * The client is the shell's BACKGROUND client for this machine: it never raises a passkey prompt by itself.
 */
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import {
  type BackgroundViewProps,
  RequestAnswer,
  type RequestCard,
  type RequestKind,
  useRegisterRequestKind,
} from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useMemo } from 'react';
import { type InputRequest, InputsChanged } from '../../../contract/index.ts';
import { DELIVER_ROUTE, listAllInputRequests, observeInput } from '../../lib/input-api.ts';
import { asksCode, titleWords } from '../../lib/input-card.ts';
import type { VaultClient } from '../../shell.tsx';
import { readFerretNames } from '../../lib/ferret-names.ts';
import { InputCard } from './input-card.tsx';
import { sayUnsure, UnsureLines } from './unsure-line.tsx';

/** A card older than this was observed a while ago: opening it reads the request again at once. */
export const STALE_CARD_MS = 60_000;

/** The Save question, once answered, says what came of it and leaves by itself after this long (the window is never left standing on a question that is answered). */
export const SAVE_ANSWERED_STAYS_MS = 2_500;

/** What the card warns of, in one line. */
const warnings = (request: InputRequest): string =>
  [request.risk, ...(request.risks ?? [])].map(risk => risk?.reason ?? '').join('\n');

/** Where the value would go, as the daemon saw it last: another site, another program at the prompt, a secret that is there by now. */
const placeSeen = ({ observed: seen }: InputRequest): string => {
  if (seen === undefined) return '';
  if (seen.kind === 'page') return [seen.origin, ...seen.fields.map(field => field.frameOrigin)].join(' ');
  if (seen.kind === 'terminal') return `${seen.program ?? ''} ${seen.promptLine}`;
  return JSON.stringify(seen);
};

/** One input request as a card of the Requests modal. */
export function inputCard(
  client: VaultClient,
  request: InputRequest,
  agentName?: string,
  onUnsure?: (request: string, words: string) => void,
): RequestCard {
  return {
    key: request.id,
    ask: request.agendaItemId,
    // A value is typed into this card: the chat of the ferret that asked says "Open the request" and never draws the field.
    from: request.sessionId,
    pending: request.state === 'pending',
    // A warning or a place that was not there when the card was read makes it another version: its answers wait again. What was typed stays, for the
    // machine redraws a request only while it is the same field.
    ...(request.signIn === undefined ? { version: `${placeSeen(request)}\n${warnings(request)}` } : {}),
    // A code is worth nothing a moment later: its card says so while it waits behind an older one.
    ...(asksCode(request) ? { runsOutAt: request.expiresAt } : {}),
    raisedAt: request.raisedAt,
    title: titleWords(request, agentName ?? 'The ferret'),
    staleAfterMs: STALE_CARD_MS,
    ...(request.signIn?.phase === 'save' ? { leaveAfterMs: SAVE_ANSWERED_STAYS_MS } : {}),
    observe: () => observeInput(client, request),
    render: ({ onDone, onRefresh, onTaken }) => (
      <RequestAnswer>
        <InputCard
          {...(agentName === undefined ? {} : { agentName })}
          client={client}
          embedded
          onDone={onDone}
          {...(onTaken === undefined ? {} : { onTaken })}
          onRefresh={onRefresh}
          {...(onUnsure === undefined ? {} : { onUnsure: words => onUnsure(request.id, words) })}
          request={request}
        />
      </RequestAnswer>
    ),
  };
}

/** The kind over one machine's client. */
export function inputRequestKind(
  client: VaultClient & Partial<Pick<PluginClient, 'subscribe'>>,
  onUnsure?: (request: string, words: string) => void,
): RequestKind {
  return {
    list: async () => {
      const listed = await listAllInputRequests(client);
      // A card is named by its ferret when the list of ferrets can be read: "Tal signs in", never a guess.
      const names = listed.some(each => each.kind === 'open')
        ? await readFerretNames(client)
        : new Map<string, string>();
      return listed.flatMap(each =>
        each.kind === 'open' ? [inputCard(client, each.request, names.get(each.request.sessionId), onUnsure)] : [],
      );
    },
    // Both wake-ups: the ask is announced a moment BEFORE the machine holds the request it stands for, so Vault's own
    // `InputsChanged` (sent when the list really holds the new state) is the one that cannot be missed.
    subscribe: changed => {
      const stops = [client.subscribe?.(AsksChangedV2, changed), client.subscribe?.(InputsChanged, changed)];
      return () => {
        for (const stop of stops) stop?.();
      };
    },
  };
}

/** Mounted once per paired machine (`shell.background`): gives that machine's input cards to the Requests modal. Draws only {@link UnsureLines}. */
export function InputRequestSource({ daemon, client }: BackgroundViewProps) {
  const kind = useMemo(
    () => inputRequestKind(client, (request, words) => sayUnsure({ daemon, request, words })),
    [client, daemon],
  );
  useRegisterRequestKind(daemon, 'vault.input', kind, DELIVER_ROUTE);
  return <UnsureLines daemon={daemon} />;
}
