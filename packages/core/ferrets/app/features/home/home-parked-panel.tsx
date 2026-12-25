/**
 * The `home.needs` panel `home-parked`: a ferret parked on the person (it declared "waiting: you to approve") that no other line
 * names gets one, so "Nothing needs you" is never said above "Ferrets now" showing "Waits for you". It reads the list the card
 * reads (`useFerretList`: Device Sync or the one shared read) and makes no request of its own.
 *
 * With Agenda ON, `ferrets.needs-you` says which ferrets have an ask on the owner (Agenda draws those), so only the parked ferrets
 * without one are here. With Agenda OFF, names cannot be matched to asks, so a parked ferret is drawn only while Asks says a SURE
 * nothing else waits (`useNeedsAnswers`); with anything else said, or Asks still unsure, the page already says something waits.
 */
import {
  daemonHomeHref,
  isOfNow,
  NavIcon,
  NeedLine,
  useAnswersSince,
  useAppHook,
  useFerretJustAsked,
  useNeeds,
  useNeedsAnswers,
  useOptionalRouter,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { useEffect, useMemo, useState } from 'react';
import { FERRETS_NEEDS_YOU_HOOK, isFerretsNeedsYou } from '../../../contract/index.ts';
import type { LiveFerretsClient } from '../../lib/client.ts';
import { useFerretList } from '../list/use-ferret-list.ts';
import { useListDaemon } from '../list/use-list-daemon.ts';
import { useNeedsYou } from '../list/use-needs-you.ts';
import { ferretChatHref } from '../new-ferret/hrefs.ts';
import { parkedLines } from './home-parked.ts';

const HOME_PARKED_ID = 'ferrets.home-parked';

/** Where Asks says its own answer (Agenda off). */
const ASKS_ID = 'asks.home-needs';

export function HomeParked({ client }: { readonly client: LiveFerretsClient }) {
  const daemon = useListDaemon();
  const provided = useAppHook(daemon, FERRETS_NEEDS_YOU_HOOK);
  const knowsWho = isFerretsNeedsYou(provided);
  const needing = useNeedsYou(knowsWho ? provided : undefined);
  const wanted = useMemo(() => [...needing.keys()], [needing]);
  const { read } = useFerretList(client, wanted);
  const asks = useNeedsAnswers().get(ASKS_ID);
  // A ferret that asked something in the last minute has no line yet: the page says so, and never "nothing" (see `useFerretJustAsked`).
  const justAsked = useFerretJustAsked(client, read.kind === 'ready' ? read.ferrets : undefined);
  const router = useOptionalRouter();
  // Agenda off: draw only on a sure 0 from Asks. Not said yet (or still reading) = not known whether something else says it.
  const asksSure0 =
    asks === 0 ||
    (typeof asks === 'object' && asks.failed === undefined && asks.reading !== true && (asks.drawn ?? 0) === 0);
  const asksUnsure =
    asks === undefined || (typeof asks === 'object' && asks.reading === true && asks.failed === undefined);
  const lines = useMemo(
    () => (read.kind === 'ready' && (knowsWho || asksSure0) ? parkedLines(read.ferrets, needing) : []),
    [read, knowsWho, asksSure0, needing],
  );
  // The list outlives the page. From the stream with the link live it is of now; read the old way it is of now only if an answer came
  // within a few seconds of this visit (or of the computer or tab coming back, which reads it again). An answer of an earlier
  // visit has its lines stand and the head hears "reading".
  const since = useAnswersSince();
  const [answeredAt, setAnsweredAt] = useState<number | undefined>(undefined);
  const answer = read.kind === 'ready' ? read.ferrets : read.kind;
  useEffect(() => setAnsweredAt(answer === 'loading' ? undefined : Date.now()), [answer]);
  const ofNow =
    read.kind === 'ready' && read.via === 'sync' && read.link === 'live' ? true : isOfNow(answeredAt, since);
  const notFinal =
    read.kind === 'ready' &&
    (read.heldAt !== undefined || read.partial === true || read.behind === true || read.link !== 'live' || !ofNow);
  useNeeds(
    HOME_PARKED_ID,
    read.kind === 'loading'
      ? undefined
      : read.kind === 'failed'
        ? { failed: 'ferrets' }
        : read.kind === 'ready' && read.stale
          ? // The newest read failed: what is drawn is old, and nobody is reading now.
            { failed: 'ferrets', drawn: lines.length }
          : !knowsWho && asksUnsure
            ? undefined
            : notFinal
              ? { reading: true, drawn: lines.length }
              : justAsked === 'yes'
                ? { reading: true, held: true, drawn: lines.length }
                : justAsked === 'unknown'
                  ? { reading: true, drawn: lines.length }
                  : lines.length,
  );
  if (daemon === undefined) return null;
  return (
    <>
      {lines.map(line => (
        <NeedLine icon={<NavIcon name="key-round" />} key={line.key} title={line.title} tone="accent" why={line.why}>
          <Button
            onClick={() =>
              router?.navigate(
                line.ferret === undefined ? `${daemonHomeHref(daemon)}/ferrets` : ferretChatHref(daemon, line.ferret),
              )
            }
          >
            {line.ferret === undefined ? 'Open list' : 'Open'}
          </Button>
        </NeedLine>
      ))}
    </>
  );
}
