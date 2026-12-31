/**
 * The `home.needs` panel `home-needs`: the cards a person must act on (a code or password to type, a secret to allow, a sign-in to
 * approve) as lines of a computer's first page, Agenda ON or OFF: a Request is not an agenda item, and Agenda leaves it out of its
 * own lines. Its button opens that card in the Requests modal. With Agenda OFF it also says the questions and the asks that wait
 * (Agenda says those when it is on), so the owner never sees two copies.
 */
import {
  daemonHomeHref,
  daemonOfClient,
  NavIcon,
  NeedLine,
  openRequest,
  useAppHook,
  useNeeds,
  useNeedsAnswers,
  useOptionalRouter,
  usePasskeyAsk,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useMemo, useRef } from 'react';
import { AGENDA_PLUGIN, AGENDA_PROVIDES } from '../asks/agenda-on.ts';
import { homeRequestLines, unexplainedBy } from './home-requests.ts';
import { useQuestionCount } from './use-question-count.ts';
import { useRequestCards } from './use-request-cards.ts';

const HOME_NEEDS_ID = 'asks.home-needs';

/** Places that wait for what THIS one says (they draw only on a sure 0 of it), so it must not wait for them. */
const WAITING_FOR_ASKS: readonly string[] = ['ferrets.home-parked'];

export interface HomeNeedsProps {
  readonly daemon: string | undefined;
  /** The app's one passkey prompt; absent where nothing can ask (then the press only reads again). */
  readonly askPasskey?: ReturnType<typeof usePasskeyAsk>;
}

export function HomeNeeds({ daemon, askPasskey }: HomeNeedsProps) {
  const agendaOn = useAppHook(daemon, AGENDA_PROVIDES, AGENDA_PLUGIN) !== undefined;
  const read = useRequestCards(daemon ?? '', daemon !== undefined);
  const lines = useMemo(() => (read.status === 'ready' ? homeRequestLines(read.cards) : []), [read]);
  const asked = useQuestionCount(daemon, daemon !== undefined && !agendaOn);
  const router = useOptionalRouter();
  const questions = asked.status === 'ready' ? asked.questions : 0;
  // What the other places say: one that has not answered (or is still reading) could be explaining an ask this line would repeat, and
  // one that stands for asks says how many ("Warden's Disk is nearly full" is a task on the owner and its own line), so they are taken off.
  const others = [...useNeedsAnswers()].filter(([id]) => id !== HOME_NEEDS_ID && !WAITING_FOR_ASKS.includes(id));
  const othersPending = others.some(
    ([, said]) =>
      said === undefined || (typeof said === 'object' && said.reading === true && said.failed === undefined),
  );
  const standFor = agendaOn
    ? 0
    : others.reduce((sum, [, said]) => sum + (typeof said === 'object' ? (said.asks ?? 0) : 0), 0);
  const unchecked = read.status === 'reading' ? 0 : read.unchecked;
  // The machine shows these once the person confirms: nothing failed, so the page says that and asks for the passkey.
  const toConfirm = read.status === 'reading' ? 0 : read.confirm;
  const stillReadingKinds = read.status === 'ready' ? read.reading : 0;
  // "More things wait" is said only when it is SURE: every kind of card and every other place answered (or failed), and the machine's
  // count is today's. A kind that could not be read leaves the cards unknown, so nothing is subtracted and the note below stands.
  const sure =
    (agendaOn || (asked.status === 'ready' && asked.stale !== true)) &&
    read.status === 'ready' &&
    unchecked + toConfirm === 0 &&
    !read.closed &&
    stillReadingKinds === 0 &&
    !othersPending;
  const known =
    !agendaOn && sure && read.status === 'ready' && asked.status === 'ready'
      ? Math.max(0, unexplainedBy(read.cards, asked.others) - standFor)
      : undefined;
  // A request stored as a notice is said by that request's own line. When NO line stands anywhere (this device may not read the
  // codes, say) nobody says it, so it is said here: the page is never empty while the machine counts something.
  const somethingStands =
    lines.length + questions > 0 ||
    others.some(([, said]) => (typeof said === 'object' ? (said.drawn ?? 0) : (said ?? 0)) > 0);
  const counted = known === 0 && !somethingStands && asked.status === 'ready' ? asked.oneOffs : known;
  // While any place reads again the last sure number stays on screen (the answer below says it is not final), so the line does not go
  // and come back on every return to the tab. It is never more than the machine counts now.
  // A kind of card that registered since then may explain some of them, so the number holds for the same kinds only.
  const { kinds } = read;
  const lastSure = useRef({ count: 0, kinds: 0 });
  useEffect(() => {
    if (counted !== undefined) lastSure.current = { count: counted, kinds };
  }, [counted, kinds]);
  const kept = lastSure.current.kinds === kinds ? lastSure.current.count : 0;
  const unexplained = agendaOn
    ? 0
    : (counted ?? (asked.status === 'ready' ? Math.min(kept, asked.others + asked.oneOffs) : 0));
  const cannotCheck = read.status === 'failed' && toConfirm === 0;
  const waiting = `${daemon === undefined ? '' : daemonHomeHref(daemon)}/asks`;
  const drawn =
    lines.length +
    (questions > 0 ? 1 : 0) +
    (unexplained > 0 ? 1 : 0) +
    (toConfirm > 0 ? 1 : 0) +
    (unchecked > 0 ? 1 : 0) +
    (read.closed ? 1 : 0);
  // A plain number says "this is all, and it is known now". Lines may stand on an older answer; the all-clear may not.
  const notFinal = read.status === 'ready' && (agendaOn || asked.status === 'ready') && (!sure || read.old);
  useNeeds(
    HOME_NEEDS_ID,
    !agendaOn && asked.status === 'failed'
      ? { failed: 'questions', drawn }
      : read.status === 'failed' || unchecked + toConfirm > 0 || read.closed
        ? // Its own line says so, with the button: the head's note would be a second copy. What stands is not known to be all.
          { reading: true, drawn }
        : read.status === 'reading' || (!agendaOn && asked.status === 'reading')
          ? undefined
          : notFinal
            ? { reading: true, drawn }
            : drawn,
  );
  const confirming = useRef(false);
  /** The press reads first: a passkey given elsewhere meanwhile counts, and then no second one is asked. */
  const confirm = async (): Promise<void> => {
    if (daemon === undefined || confirming.current) return;
    confirming.current = true;
    try {
      if (!(await read.retry())) return;
      // A prompt that broke confirmed nothing: the line stays, with its button.
      const confirmed = await askPasskey?.(daemon, { act: 'see your requests' }).catch(() => false);
      if (confirmed === true) await read.retry();
    } finally {
      confirming.current = false;
    }
  };
  if (daemon === undefined) return null;
  return (
    <>
      {questions === 0 ? null : (
        <NeedLine
          icon={<NavIcon name="inbox" />}
          title={`${String(questions)} ${questions === 1 ? 'question waits' : 'questions wait'} for you`}
          tone="accent"
          why={questions === 1 ? 'Your ferret asked it.' : 'Your ferrets asked them.'}
        >
          <Button onClick={() => router?.navigate(waiting)}>Answer</Button>
        </NeedLine>
      )}
      {unexplained === 0 ? null : (
        <NeedLine
          icon={<NavIcon name="inbox" />}
          title={`${String(unexplained)} more ${unexplained === 1 ? 'thing waits' : 'things wait'} for you`}
          tone="accent"
          why="A ferret or this computer is waiting for your OK."
        >
          <Button onClick={() => router?.navigate(waiting)}>Open</Button>
        </NeedLine>
      )}
      {lines.map(line => (
        <NeedLine
          icon={<NavIcon name="key-round" />}
          key={line.key}
          title={<>{line.title}</>}
          tone={line.tone}
          why={line.why}
        >
          <Button onClick={() => openRequest({ daemon, ask: line.ask })}>{line.act}</Button>
        </NeedLine>
      ))}
      {toConfirm === 0 ? null : (
        <NeedLine
          icon={<NavIcon name="key-round" />}
          title="Confirm it’s you to see your requests"
          tone="accent"
          why="This computer asks for your passkey first. Something may be waiting for you."
        >
          <Button data-need-acts="" onClick={() => void confirm()}>
            Confirm it’s you
          </Button>
        </NeedLine>
      )}
      {cannotCheck ? (
        <NeedLine
          icon={<NavIcon name="inbox" />}
          title="Could not check your requests"
          tone="quiet"
          why="Something may be waiting for you. Try again."
        >
          <Button data-need-acts="" onClick={() => void read.retry()}>
            Try again
          </Button>
        </NeedLine>
      ) : null}
      {unchecked === 0 || cannotCheck ? null : (
        <NeedLine
          icon={<NavIcon name="inbox" />}
          title="Some requests could not be checked"
          tone="quiet"
          why="Others may be waiting for you. Try again."
        >
          <Button data-need-acts="" onClick={() => void read.retry()}>
            Try again
          </Button>
        </NeedLine>
      )}
      {read.closed ? (
        <NeedLine
          icon={<NavIcon name="inbox" />}
          title="Some requests cannot be shown"
          tone="quiet"
          why="Their part of the app is closed until the app and this computer match. The line at the top of the page does that."
        />
      ) : null}
    </>
  );
}

export const createHomeNeedsPanel = (client: PluginClient) => {
  const daemon = daemonOfClient(client);
  return (_props: PanelProps) => <HomeNeeds askPasskey={usePasskeyAsk()} daemon={daemon} />;
};
