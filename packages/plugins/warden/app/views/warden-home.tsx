/**
 * The Warden's two places on a computer's first page: its lines in "Needs you" (`home.needs`) and its one quiet fact at
 * the foot (`home.foot`). Both read through ONE shared status read (`lib/warden-home-read.ts`).
 *
 * The recent results the old dashboard listed are on the Warden page ("Recent triggers", each opens its report).
 */

import {
  daemonOfClient,
  NeedLine,
  type NeedsAnswer,
  QuietFact,
  useNeeds,
  useOptionalRouter,
  useScreenHref,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { useState } from 'react';
import { CircleHelp, HardDrive, ShieldAlert } from 'lucide-react';
import { titledNeed, wardenFootFact, wardenHomeNeeds } from '../features/warden/warden-home-model.ts';
import { useFerretHomeTitles } from '../lib/ferret-home-titles.ts';
import { type WardenHomeRead, useWardenHomeRead, wardenHomeStore } from '../lib/warden-home-read.ts';
import { wardenWaitingNotices } from '../features/warden/warden-status-model.ts';
import { useWardenOffer, WardenOfferLine, withOffer } from './warden-offer.tsx';

/** Where the Warden page is: the shell's address for it, else the plain path. */
function useWardenPageHref(daemon: string): string {
  return useScreenHref()(daemon, 'warden', 'warden') ?? `/d/${encodeURIComponent(daemon)}/warden`;
}

/**
 * What the Warden tells "Needs you": a plain number only when it is sure it is all and known now. An old answer (the newest polls failed) or
 * a status that left `notices` or `ferretNotices` out (the daemon could not read them: unknown, never none) says `failed` beside what is drawn. `asks` is how many
 * open asks on the owner of a kind other than a notice (its machine-own `task`, "Disk is nearly full") the lines stand for, the ones behind
 * "N more" included, so the Asks card does not say them a second time.
 */
export function wardenNeedsAnswer(read: WardenHomeRead, drawn: number): NeedsAnswer {
  if (read.kind === 'reading') return undefined;
  if (read.kind === 'failed') return { failed: 'ferret checks' };
  const asks = wardenWaitingNotices(read.status).length;
  const sure =
    read.newestFailed !== true && read.status.notices !== undefined && read.status.ferretNotices !== undefined;
  const checking = sure && read.checking === true;
  if (sure && !checking && asks === 0) return drawn;
  return {
    ...(sure ? {} : { failed: 'ferret checks' }),
    ...(checking ? { reading: true as const } : {}),
    drawn,
    ...(asks === 0 ? {} : { asks }),
  };
}

/** Closes one notice about a ferret, as Agenda's "Got it" does (here "Got it" would sound as if the prompt were answered), and reads the status again. A refusal stays on the button, never silent. */
function Dismiss({ client, ferret, notice }: { client: PluginClient; ferret: string; notice: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const press = async (): Promise<void> => {
    setState('busy');
    try {
      await client.call('POST /v1/ferrets/:ferretId/agenda', {
        params: { ferretId: ferret },
        body: { action: 'resolve', id: notice },
        headers: { 'x-fy-request-id': crypto.randomUUID() },
      });
      wardenHomeStore(client).again();
    } catch {
      setState('failed');
    }
  };
  return (
    <Button busy={state === 'busy'} busyLabel="Closing…" onClick={() => void press()} variant="quiet">
      {state === 'failed' ? 'Try again' : 'Dismiss'}
    </Button>
  );
}

export function createWardenNeedsPanel(client: PluginClient) {
  return function WardenNeedsPanel(_props: PanelProps) {
    const daemon = daemonOfClient(client) ?? 'this';
    const read = useWardenHomeRead(client);
    const href = useScreenHref();
    const router = useOptionalRouter();
    const page = useWardenPageHref(daemon);
    const needs = read.kind === 'ok' ? wardenHomeNeeds(read.status) : [];
    const titles = useFerretHomeTitles(
      client,
      needs.flatMap(need => ('ferret' in need ? [need.ferret] : [])),
    );
    const offer = useWardenOffer(client);
    useNeeds('warden.warden-needs', withOffer(wardenNeedsAnswer(read, needs.length), offer.state));
    return (
      <>
        {offer.state === 'shown' ? <WardenOfferLine client={client} onClose={offer.close} /> : null}
        {needs.map(each => {
          const need = titledNeed(each, titles);
          const to =
            need.kind === 'ferret' || need.kind === 'ferret-notice'
              ? (href(daemon, 'conversation', 'chat', { ferret: need.ferret }) ?? page)
              : page;
          return (
            <NeedLine
              icon={
                need.kind === 'notice' ? (
                  <HardDrive size={17} />
                ) : need.kind === 'more' ? (
                  <CircleHelp size={17} />
                ) : (
                  <ShieldAlert size={17} />
                )
              }
              key={need.key}
              title={need.title}
              tone={need.tone}
              why={need.why}
            >
              <Button onClick={() => router?.navigate(to)}>Look</Button>
              {need.kind === 'ferret-notice' ? (
                <Dismiss client={client} ferret={need.ferret} notice={need.notice} />
              ) : null}
            </NeedLine>
          );
        })}
      </>
    );
  };
}

export function createWardenFootPanel(client: PluginClient) {
  return function WardenFootPanel(_props: PanelProps) {
    const daemon = daemonOfClient(client) ?? 'this';
    const read = useWardenHomeRead(client);
    const page = useWardenPageHref(daemon);
    if (read.kind !== 'ok') return null;
    const fact = wardenFootFact(read.status, Date.now());
    return (
      <QuietFact tone={fact.tone} to={page}>
        {fact.words}
      </QuietFact>
    );
  };
}
