/**
 * ACCESS' REQUEST KIND FOR A FERRET'S ASK TO ADD A DEVICE (docs/pairing.md, "A ferret asks for a pairing"): one more kind on the one request
 * card, drawn whole in the window, in the asking ferret's chat, on its item and in a list.
 *
 * - NO CODE IS HERE, BEFORE OR AFTER. The card carries the ferret's words (a name and a reason), what it asked, and two buttons. Allow
 *   opens THIS device's own Add a device screen, which makes the code on a second press, with the passkey, and keeps it in its own state
 *   (the same screen Settings uses, so it carries the same screen marker for as long as the code stands). The machine ends the request when that
 *   code is made, on every device; the screen that holds the code is hosted by the shell, so it does not leave with the card.
 * - THE FERRET'S WORDS ARE ALWAYS MARKED AS ITS OWN: "A ferret asks", the name in quotes, the reason as a quotation, plain text. The rights
 *   are said by this program, and the screen starts on limited whatever was asked.
 * - A DEVICE THAT MAY NOT PAIR sees no ask at all (the list answers it nothing), and one whose answer is refused is shown the card without
 *   its buttons by the request seam.
 */
import {
  type BackgroundViewProps,
  RequestButtons,
  type RequestCard,
  type RequestKind,
  useRegisterRequestKind,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useMemo, useState } from 'react';
import type { PairAskView } from '../../../contract/index.ts';
import { pairingClientOf } from '../../daemon-scope.tsx';
import { pairPhoneRequests } from '../../pair-phone-host.tsx';
import { type PairingClient, readPairAsks, refusePairAsk } from '../settings/add-device-api.ts';

type KindClient = Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;

/** The window's heading. */
export const PAIR_ASK_TITLE = 'Add a device?';

/** How long the card says what was decided before the window closes by itself. */
const DECIDED_STAYS_MS = 3_000;

/** What the ferret asked, in this program's own words. */
const ASKED_SENTENCE = {
  limited: 'It asks for limited rights: it can chat with ferrets and look.',
  full: 'It asks for full rights: everything this machine allows. You choose the rights on the next screen, which starts on limited.',
} as const;

function PairAskCard({
  daemon,
  client,
  ask,
  onDone,
  onTaken,
}: {
  readonly daemon: string;
  readonly client: PairingClient;
  readonly ask: PairAskView;
  readonly onDone: () => void;
  /** The machine took his No: the words he left in the host's message box follow it. */
  readonly onTaken?: (() => void) | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const [says, setSays] = useState<string | undefined>(undefined);
  const refuse = async () => {
    setBusy(true);
    try {
      await refusePairAsk(client, ask.id);
      onTaken?.();
      onDone();
    } catch (cause) {
      setSays(cause instanceof Error ? cause.message : 'The machine did not take the answer.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="flex min-w-0 flex-col gap-3" data-pair-ask={ask.id}>
      <p className="m-0 break-words text-cell leading-base text-fg-muted" data-pair-ask-asked="">
        A ferret asks for a device to be added, called{' '}
        <span className="font-semibold text-fg" data-pair-ask-name="">
          “{ask.name}”
        </span>
        .
      </p>
      <p className="m-0 break-words text-cell leading-base text-fg-muted" data-pair-ask-rights="">
        {ASKED_SENTENCE[ask.askedRights]}
      </p>
      <figure className="m-0 flex min-w-0 flex-col gap-0.5 border-l-2 border-border pl-3" data-pair-ask-why="">
        <figcaption className="text-cell leading-base text-fg-muted">The ferret says why:</figcaption>
        <blockquote className="m-0 break-words text-cell leading-base text-fg">{ask.why}</blockquote>
      </figure>
      <p className="m-0 break-words text-cell leading-base text-fg-muted">
        Allow opens your own Add a device screen. You make the code there with your passkey; the ferret is never told
        it.
      </p>
      <RequestButtons says={says}>
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="primary"
            className="min-h-[44px]"
            data-pair-ask-allow=""
            disabled={busy}
            onClick={() => pairPhoneRequests.open(daemon, { id: ask.id, name: ask.name, askedRights: ask.askedRights })}
          >
            Allow: open Add a device
          </Button>
          <Button
            type="button"
            className="min-h-[44px]"
            data-pair-ask-no=""
            disabled={busy}
            onClick={() => void refuse()}
          >
            {busy ? 'Saying no…' : 'No'}
          </Button>
        </span>
      </RequestButtons>
    </section>
  );
}

function cardOf(daemon: string, client: PairingClient, ask: PairAskView): RequestCard {
  return {
    key: `pair-ask:${ask.id}`,
    ...(ask.ask === undefined ? {} : { ask: ask.ask }),
    pending: true,
    // No field, no value, no code: it may be drawn whole anywhere.
    anywhere: true,
    from: ask.ferret,
    raisedAt: ask.raisedAt,
    title: PAIR_ASK_TITLE,
    leaveAfterMs: DECIDED_STAYS_MS,
    render: ({ onDone, onTaken }) => (
      <PairAskCard daemon={daemon} client={client} ask={ask} onDone={() => onDone()} onTaken={onTaken} />
    ),
  };
}

/** The kind over one machine's client. A machine that does not know the route, or a device that may not pair, has none. */
export function pairAskKind(daemon: string, client: KindClient): RequestKind {
  const pairing = pairingClientOf(client);
  return {
    list: async () => {
      try {
        const { asks } = await readPairAsks(pairing);
        return asks.map(ask => cardOf(daemon, pairing, ask));
      } catch (cause) {
        // Read by what it carries, not by a class: the client turns a refusal into its own error type.
        const status = (cause as { readonly status?: unknown } | null)?.status;
        if (status === 403 || status === 404) return [];
        throw cause;
      }
    },
    subscribe: changed => client.subscribe?.(AsksChangedV2, changed) ?? (() => undefined),
  };
}

/** Mounted once per paired machine (`shell.background`): gives that machine's pairing asks to the Requests window. Draws nothing. */
export function PairAskSource({ daemon, client }: BackgroundViewProps) {
  const kind = useMemo(() => pairAskKind(daemon, client), [daemon, client]);
  useRegisterRequestKind(daemon, 'pair-ask', kind, 'POST /v1/pair/asks/answer');
  return null;
}
