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
import { CircleHelp, HardDrive, ShieldAlert } from 'lucide-react';
import { wardenFootFact, wardenHomeNeeds } from '../features/warden/warden-home-model.ts';
import { type WardenHomeRead, useWardenHomeRead } from '../lib/warden-home-read.ts';
import { wardenNeedsYouFerrets, wardenWaitingNotices } from '../features/warden/warden-status-model.ts';

/** Where the Warden page is: the shell's address for it, else the plain path. */
function useWardenPageHref(daemon: string): string {
  return useScreenHref()(daemon, 'warden', 'warden') ?? `/d/${encodeURIComponent(daemon)}/warden`;
}

/**
 * What the Warden tells "Needs you": a plain number only when it is sure it is all and known now. An old answer (the newest polls failed) or
 * a status that left `notices` out (the daemon could not read them: unknown, never none) says `failed` beside what is drawn. `asks` is how many
 * open asks on the owner of a kind other than a notice (its machine-own `task`, "Disk is nearly full") the lines stand for, the ones behind
 * "N more" included, so the Asks card does not say them a second time; `about` names the ferrets the lines are about, so Agenda draws a notice
 * of the Warden's about any OTHER ferret (a notice no flag stands behind, such as "it is not restarted any more") and no second copy.
 */
export function wardenNeedsAnswer(read: WardenHomeRead, drawn: number): NeedsAnswer {
  if (read.kind === 'reading') return undefined;
  if (read.kind === 'failed') return { failed: 'ferret checks' };
  const asks = wardenWaitingNotices(read.status).length;
  const sure = read.newestFailed !== true && read.status.notices !== undefined;
  const checking = sure && read.checking === true;
  const about = wardenNeedsYouFerrets(read.status);
  if (sure && !checking && asks === 0 && about.length === 0) return drawn;
  return {
    ...(sure ? {} : { failed: 'ferret checks' }),
    ...(checking ? { reading: true as const } : {}),
    drawn,
    ...(asks === 0 ? {} : { asks }),
    ...(about.length === 0 ? {} : { about }),
  };
}

export function createWardenNeedsPanel(client: PluginClient) {
  return function WardenNeedsPanel(_props: PanelProps) {
    const daemon = daemonOfClient(client) ?? 'this';
    const read = useWardenHomeRead(client);
    const href = useScreenHref();
    const router = useOptionalRouter();
    const page = useWardenPageHref(daemon);
    const needs = read.kind === 'ok' ? wardenHomeNeeds(read.status) : [];
    useNeeds('warden.warden-needs', wardenNeedsAnswer(read, needs.length));
    return (
      <>
        {needs.map(need => {
          const to =
            need.kind === 'ferret' ? (href(daemon, 'conversation', 'chat', { ferret: need.ferret }) ?? page) : page;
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
