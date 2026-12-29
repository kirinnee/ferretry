/**
 * THE DECISIONS TAB (Work E16): the agendas on this topic that wait on the owner, the most urgent and the longest waiting first, each
 * answerable where it stands. The order is the board's: what each answer frees, most first (a machine without a board orders by urgency and age).
 * The controls are those of the agenda's CURRENT round: each decision reads the agenda again whenever the topic moves (an answer, a rewrite, a
 * new round) and draws the action and etag it just read, so a rewrite while the page was open changes the buttons, a new round clears "Sent.",
 * and a press sends the etag of the read that drew the button (a rewrite since is refused and read again, never answered blind). A choice shows
 * its options with the writer's recommendation marked and its reason. A form is answered with the CLI's `--values` (no field is drawn here yet).
 * An OLD ask read as this topic's own agenda is answered where it always was: it gets a link to it, never buttons that would answer 404.
 * An agenda about tasks also offers the slot `agenda.decision-action` (Board's spec gate: the version of the plan and the way to it): a panel there
 * may claim some of the agenda's own options as its own, and the row then draws the rest. With no panel installed the row is the agenda's alone.
 * THE YES TO A PLAN OR A DESIGN IS NEVER OFFERED HERE, whatever a panel says or does not say: none of its text stands on the row. The row says where
 * it is read, and Approve stands there.
 * What a panel's press came to (a refusal) is kept by THIS TAB, keyed to the agenda and the task: a live refresh can close the agenda (and
 * drop its row, the panel with it) while the press is in flight, and the sentence must still be read. It shows under its row, or, when the row is
 * gone, under the list.
 */

import { type AgendaSummaryRead, isTold, type MoreOpen } from '@ferretry/core-asks/contract/v2';
import { Clock } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAskedAnew } from '../../hooks/use-asked-anew.ts';
import { useDecisionRanking } from '../../hooks/use-decision-ranking.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { useAgendaLinks } from '../../lib/agenda-links.ts';
import { readAsk } from '../../lib/ask-find.ts';
import { askAge } from '../../lib/ask-time.ts';
import { isHeldChange, OPEN_HELD_LABEL } from '../../lib/held-change.ts';
import { AGENDA_DECISION_ACTION_SLOT, type AgendaDecisionSlotProps } from '../../../contract/slots.ts';
import { askedOf, itemPageOf } from '../../lib/item-page.ts';
import { PLAN_YES, planAskOf } from '../../lib/plan-ask.ts';
import { asksForWords } from '../../lib/change-words.ts';
import { answerChoices, isOldAsk, rankedWaiting } from '../../lib/topic-model.ts';
import { type AgendaOpenRead, readOpenAgenda } from '../../lib/topic-read.ts';
import {
  Button,
  openRequest,
  PanelSlot,
  RouteLink,
  useOptionalRouter,
  useSlotHasUsablePanels,
  WorkProse,
} from '../../shell.ts';

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sending'; readonly key: string }
  /** The reply went in for the round whose etag this is; a round with another etag is a new round. */
  | { readonly kind: 'sent'; readonly etag: string }
  | { readonly kind: 'refused'; readonly message: string };

const IDLE: Phase = { kind: 'idle' };

/** What a panel said a press came to, kept at the tab: the agenda it was pressed on, the task, the sentence. */
interface Outcome {
  readonly agenda: string;
  readonly task: string;
  readonly sentence: string;
}

/** The tab's outcomes after a panel told one (a `null` sentence clears it): one per agenda and task, the newest last. */
const withOutcome = (
  current: readonly Outcome[],
  agenda: string,
  task: string,
  sentence: string | null,
): readonly Outcome[] => {
  const rest = current.filter(each => each.agenda !== agenda || each.task !== task);
  return sentence === null ? rest : [...rest, { agenda, task, sentence }];
};

/**
 * A refusal that lands below the fold on a phone is brought into view ONCE, when it appears: the button then reads as refused. One function
 * for every drawing: a new one each time is called again at each drawing, and pulled a page the person had scrolled back to the refusal.
 */
const intoView = (node: HTMLElement | null): void => node?.scrollIntoView?.({ block: 'nearest' });

function Outcomes({ outcomes }: { readonly outcomes: readonly Outcome[] }) {
  return (
    <>
      {outcomes.map(each => (
        <p
          className="fy-topic__error"
          data-decision-outcome={each.agenda}
          data-task={each.task}
          // Another sentence is another refusal: a new line, brought into view for itself.
          key={`${each.agenda} ${each.task} ${each.sentence}`}
          ref={intoView}
          role="alert"
        >
          {each.sentence}
        </p>
      ))}
    </>
  );
}

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that answer.';

function Decision({
  runtime,
  topic,
  summary,
  stamp,
  frees,
  openIt,
  itemTo,
  outcomes,
  onOutcome,
  onAnswered,
}: {
  readonly runtime: AgendaRuntime;
  readonly topic: string;
  readonly summary: AgendaSummaryRead;
  /** Changes whenever the topic read did: the agenda's round is read again on it. */
  readonly stamp: string;
  /** How many tasks the board says answering it frees; absent when it ranks nothing. */
  readonly frees: number | undefined;
  /** Where an OLD ask is answered (and how to get there); absent for an agenda of the new kind. */
  readonly openIt: { readonly to: string; readonly go: (to: string) => void } | undefined;
  /** Where this agenda's own page is: a form is answered there, and so is a yes that needs a typed word; the row links to it. */
  readonly itemTo: { readonly to: string; readonly go: (to: string) => void };
  /** What the panels said about presses on this agenda (kept by the tab). */
  readonly outcomes: readonly Outcome[];
  readonly onOutcome: (agenda: string, task: string, sentence: string | null) => void;
  readonly onAnswered: () => void;
}) {
  const [read, setRead] = useState<AgendaOpenRead | null>(null);
  const [raw, setPhase] = useState<Phase>(IDLE);
  const [turn, setTurn] = useState(0);
  // The options a panel in the decision slot answers itself (Board's Approve): the row draws no button of its own for them.
  const [claimed, setClaimed] = useState<readonly string[]>([]);
  const claim = useCallback((ids: readonly string[]) => setClaimed(ids), []);
  const hasPanel = useSlotHasUsablePanels(runtime.connection.daemonId, AGENDA_DECISION_ACTION_SLOT);
  const pressing = useRef(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const { answers } = runtime;
  const daemon = runtime.connection.daemonId;
  /** Answered from this device a moment ago, and still on its way (the page was opened again meanwhile). */
  const onItsWay = () => answers.onItsWay(daemon, summary.id);
  const away = useSyncExternalStore(answers.outbox.subscribe, onItsWay, onItsWay);
  // A held configuration change is opened, never answered here: who raised it is read from the ask itself, and nothing is offered until that is known.
  const [held, setHeld] = useState<boolean | 'unread' | undefined>(undefined);
  const [heldTurn, setHeldTurn] = useState(0);
  /** Who raised the ask and as what, read with it: what the row may offer of the Board's question about a plan rests on it. */
  const [by, setBy] = useState<{ readonly raiser?: string | undefined; readonly raiseKey?: string | undefined }>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: `heldTurn` is the owner's Try again
  useEffect(() => {
    let live = true;
    readAsk(runtime.client, summary.id).then(
      found => {
        if (!live) return;
        setBy({ raiser: found.raiser, raiseKey: found.raiseKey });
        setHeld(isHeldChange({ raiser: found.raiser, raiseKey: found.raiseKey }));
      },
      // Not known is never "ordinary": no answer is offered until the read works.
      () => live && setHeld('unread'),
    );
    return () => {
      live = false;
    };
  }, [runtime.client, summary.id, heldTurn]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` and `turn` re-read the agenda: the topic moved, or a refusal said the round did
  useEffect(() => {
    let live = true;
    readOpenAgenda(runtime.client, summary.id).then(
      found => live && setRead(found),
      () => live && setRead(null),
    );
    return () => {
      live = false;
    };
  }, [runtime.client, summary.id, summary.at, summary.action, stamp, turn]);
  // "Sent." belongs to the round it was sent for: a new open round (another etag) is a fresh question.
  const phase = raw.kind === 'sent' && raw.etag !== read?.etag ? IDLE : raw;
  // The controls are the current round's. Until the read of a rewritten agenda lands, an action the summary no longer shows draws none.
  // An item page decides by its TYPE: a to-do, a form and a long form are read and answered on their own page, so the row offers no
  // Got it or Later that could close one without a look.
  const page = read === null ? undefined : itemPageOf(read);
  const onItsPage = page?.type === 'todo' || page?.type === 'form' || page?.type === 'long-form';
  const answerable =
    held !== false || read === null || openIt !== undefined || read.action.type !== summary.action || onItsPage
      ? []
      : answerChoices(read.action);
  const plan = planAskOf(by);
  const offered = answerable.filter(
    choice => !claimed.includes(choice.key) && (plan === undefined || choice.key !== PLAN_YES),
  );
  /** The way to the text, where no panel shows one: its item, with Approve under it. */
  const toRead = plan !== undefined && answerable.some(each => each.key === PLAN_YES) && !claimed.includes(PLAN_YES);
  /** A risky yes needs a word typed first: it is given on the item's page, never here. */
  const guarded = offered.find(choice => choice.key === read?.request?.match?.yes);
  /** Change on the Board's plan question needs the owner's words: a row never sends it, it opens the item (where the box is). */
  const wordy = offered.find(choice => asksForWords({ raiser: by.raiser }, choice.key));
  const pickable = offered.filter(choice => choice !== guarded && choice !== wordy);
  /** Later is a small clock beside the age, never a big button among the answers: the row holds ANSWERS only. */
  const later = pickable.find(choice => choice.reply.type === 'later');
  const choices = pickable.filter(choice => choice !== later);
  const answerRow = useRef<HTMLDivElement>(null);
  const [stacked, setStacked] = useState(false);
  // An answer of more than two lines puts them all under each other: measured side by side (what two lines clip, hides).
  useLayoutEffect(() => {
    const row = answerRow.current;
    if (row === null) return;
    const measure = (): void => {
      row.removeAttribute('data-stack');
      // More than three answers always stand under each other; with fewer, a label of more than two lines does it too.
      const over =
        choices.length > 3 ||
        [...row.querySelectorAll<HTMLElement>('.fy-topic__answer-label')].some(
          label => label.scrollHeight > label.clientHeight + 1,
        );
      setStacked(over);
      if (over) row.setAttribute('data-stack', '');
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(row.parentElement ?? row);
    return () => watch.disconnect();
  });
  const anew = useAskedAnew({
    id: summary.id,
    asked: read === null ? undefined : askedOf(summary.title, read),
    over: phase.kind === 'sent',
    sending: phase.kind === 'sending',
  });
  const press = async (key: string): Promise<void> => {
    const choice = pickable.find(each => each.key === key);
    if (read === null || choice === undefined || pressing.current) return;
    const changed = choice === later ? undefined : anew.holds();
    if (changed !== undefined) {
      setPhase({ kind: 'refused', message: changed });
      return;
    }
    pressing.current = true;
    setPhase({ kind: 'sending', key });
    const { etag } = read;
    try {
      // The outbox of every answer (`ask-answers.ts`): on this device it is given, and the machine hears it behind that.
      const posted = await answers.reply(
        daemon,
        { id: read.id, title: summary.title, about: { kind: 'machine' } },
        read,
        choice.reply,
      );
      if (posted.kept) setPhase({ kind: 'sent', etag });
      await posted.outcome;
      setPhase({ kind: 'sent', etag });
      onAnswered();
    } catch (failure) {
      setPhase({ kind: 'refused', message: wordsOf(failure) });
      setTurn(value => value + 1);
      // Read here; on a page he has left it stays for the list.
      if (here.current) answers.seen(daemon, read.id);
    } finally {
      pressing.current = false;
    }
  };
  const action = read?.action;
  return (
    <li className="fy-topic__decision kt-panel" data-agenda={summary.id} data-urgency={summary.urgency}>
      <div className="fy-topic__decision-head">
        <h3 className="fy-topic__decision-title">{summary.title}</h3>
        <span className="fy-topic__decision-side">
          <span className="fy-topic__muted">{askAge(summary.at)}</span>
          {later === undefined ? null : (
            <Button
              aria-label="Later"
              busy={phase.kind === 'sending' && phase.key === later.key}
              className="fy-topic__later"
              data-decision-later=""
              disabled={away || phase.kind === 'sending' || phase.kind === 'sent'}
              onClick={() => void press(later.key)}
              type="button"
              variant="quiet"
            >
              <Clock aria-hidden="true" size={18} />
            </Button>
          )}
        </span>
      </div>
      {frees === undefined || frees === 0 ? null : (
        <p className="fy-topic__muted" data-frees="">
          Answering this frees {frees} {frees === 1 ? 'task' : 'tasks'}.
        </p>
      )}
      {read === null ? null : (
        <WorkProse docKey={`agenda:${summary.id}:now`} text={page === undefined ? read.agenda.whereWeAre : page.now} />
      )}
      {openIt === undefined && held === false && action?.type === 'choice' ? (
        <p className="fy-topic__why" data-why="">
          Recommended: {action.options.find(option => option.id === action.recommended)?.label}. {action.why}
        </p>
      ) : null}
      {openIt === undefined && onItsPage ? (
        <p className="fy-topic__muted" data-form-note="">
          {page?.type === 'todo'
            ? 'This is a to-do: tick it on its page.'
            : 'This one is a form: answer it on its page.'}{' '}
          <RouteLink data-open-form="" onNavigate={itemTo.go} to={itemTo.to}>
            Open it
          </RouteLink>
        </p>
      ) : null}
      {openIt === undefined && action?.type === 'form' && page === undefined ? (
        <p className="fy-topic__muted" data-form-note="">
          This one is a form: answer it with <code>fy topic agenda answer {summary.id} --values file.yaml</code>.
        </p>
      ) : null}
      {openIt === undefined ? null : (
        <p className="fy-topic__muted" data-old-ask="">
          This is an earlier kind of ask: it is answered on its own page.{' '}
          <RouteLink data-open-it="" onNavigate={openIt.go} to={openIt.to}>
            Open it
          </RouteLink>
        </p>
      )}
      {hasPanel && openIt === undefined && read !== null && read.agenda.links.tasks.length > 0 ? (
        <PanelSlot
          daemon={runtime.connection.daemonId}
          props={
            {
              agenda: summary.id,
              topic,
              tasks: read.agenda.links.tasks,
              stamp,
              claim,
              onDone: onAnswered,
              outcome: (task, sentence) => onOutcome(summary.id, task, sentence),
            } satisfies AgendaDecisionSlotProps
          }
          slot={AGENDA_DECISION_ACTION_SLOT}
          subject={summary.id}
        />
      ) : null}
      {toRead ? (
        <RouteLink className="kt-btn" data-read-plan="" onNavigate={itemTo.go} to={itemTo.to}>
          {plan?.kind === 'design' ? 'Read the design' : 'Read the spec'}
        </RouteLink>
      ) : null}
      <Outcomes outcomes={outcomes} />
      {held === 'unread' && openIt === undefined ? (
        <p className="fy-topic__muted" data-held-unread="" role="status">
          Couldn’t read who asks this, so it can’t be answered here yet.{' '}
          <Button
            onClick={() => {
              setHeld(undefined);
              setHeldTurn(turn => turn + 1);
            }}
            size="sm"
            type="button"
            variant="quiet"
          >
            Try again
          </Button>
        </p>
      ) : null}
      {held === true ? (
        <div className="fy-topic__answers">
          <Button
            data-open-held=""
            onClick={() => openRequest({ daemon, ask: summary.id })}
            type="button"
            variant="primary"
          >
            {OPEN_HELD_LABEL}
          </Button>
        </div>
      ) : null}
      <div className="fy-topic__answers" data-stack={stacked ? '' : undefined} ref={answerRow}>
        {choices.map(choice => (
          <Button
            busy={phase.kind === 'sending' && phase.key === choice.key}
            className="fy-topic__answer"
            data-recommended={choice.recommended ? '' : undefined}
            disabled={away || phase.kind === 'sending' || phase.kind === 'sent'}
            key={choice.key}
            onClick={() => void press(choice.key)}
            type="button"
            variant="primary"
          >
            <span className="fy-topic__answer-label">{choice.label}</span>
            {choice.recommended && choices.length > 1 ? (
              <span aria-hidden="true" className="fy-topic__pick">
                My pick
              </span>
            ) : null}
            {choice.recommended && choices.length > 1 ? <span className="sr-only">, my pick</span> : null}
          </Button>
        ))}
      </div>
      {guarded === undefined ? null : (
        <p className="fy-topic__muted" data-needs-word="">
          “{guarded.label}” needs a word typed first.{' '}
          <RouteLink data-open-page="" onNavigate={itemTo.go} to={itemTo.to}>
            Open it
          </RouteLink>
        </p>
      )}
      {wordy === undefined ? null : (
        <p className="fy-topic__muted" data-needs-words="">
          “{wordy.label}” needs your words.{' '}
          <RouteLink data-open-page="" onNavigate={itemTo.go} to={itemTo.to}>
            Open it
          </RouteLink>
        </p>
      )}
      {phase.kind === 'sent' ? (
        <p className="fy-topic__muted" role="status">
          Sent.
        </p>
      ) : null}
      {phase.kind === 'refused' ? (
        <p className="fy-topic__error" role="alert">
          {phase.message}
        </p>
      ) : null}
    </li>
  );
}

/** What came of the owner's answers on this topic: quiet lines that open the item, never one that asks (an item asleep, `isTold`). */
function NewAnswers({
  agendas,
  hrefOf,
}: {
  readonly agendas: readonly AgendaSummaryRead[];
  readonly hrefOf: (id: string) => string;
}) {
  const told = agendas.filter(isTold);
  if (told.length === 0) return null;
  return (
    <ul aria-label="New answers" className="fy-topic__list" data-new-answers="">
      {told.map(agenda => (
        <li className="fy-topic__log-row kt-panel" data-agenda={agenda.id} key={agenda.id}>
          <span className="fy-topic__decision-title">
            <RouteLink to={hrefOf(agenda.id)}>{agenda.title}</RouteLink>
          </span>
          <span className="fy-topic__muted">New answer</span>
        </li>
      ))}
    </ul>
  );
}

export function TopicDecisions({
  runtime,
  topic,
  lead,
  agendas,
  more,
  stamp,
  onAnswered,
}: {
  readonly runtime: AgendaRuntime;
  readonly topic: string;
  /** The topic's lead ferret, whose page an old ask opens on. */
  readonly lead: string | undefined;
  /** Every open agenda of the topic that could be read, and the closed ones its read listed (the topic's page reads them). */
  readonly agendas: readonly AgendaSummaryRead[];
  /** Whether open agendas may still be missing from `agendas`. */
  readonly more: MoreOpen;
  /** Changes whenever the topic read did. */
  readonly stamp: string;
  readonly onAnswered: () => void;
}) {
  // The board ranks what each decision frees; it is read again when the topic moves or the board does (one read for a burst).
  const ranking = useDecisionRanking(runtime, topic, stamp);
  const links = useAgendaLinks();
  const router = useOptionalRouter();
  const daemon = runtime.connection.daemonId;
  const waiting = rankedWaiting(agendas, ranking);
  // With no lead ferret the machine's own page opens the item by its id.
  const hrefOf = (id: string): string =>
    lead === undefined ? `${links.agenda(daemon)}?ask=${encodeURIComponent(id)}` : links.ask(daemon, lead, id);
  const answers = <NewAnswers agendas={agendas} hrefOf={hrefOf} />;
  const [outcomes, setOutcomes] = useState<readonly Outcome[]>([]);
  const onOutcome = useCallback(
    (agenda: string, task: string, sentence: string | null) =>
      setOutcomes(current => withOutcome(current, agenda, task, sentence)),
    [],
  );
  // An outcome whose agenda has left the list (a live refresh closed it while the press was in flight) is read under the list.
  const gone = outcomes.filter(each => !waiting.some(row => row.id === each.agenda));
  const note =
    more === 'none' ? null : (
      <p className="fy-topic__muted" data-more-open={more} role="status">
        {more === 'reading'
          ? 'Reading the rest of the open agendas…'
          : 'More agendas are open on this topic than could be read here: answer these and the rest will show.'}
      </p>
    );
  if (waiting.length === 0)
    return (
      <>
        {more === 'reading' ? null : (
          <p className="fy-topic__muted" data-empty="decisions" role="status">
            Nothing on this topic waits for you.
          </p>
        )}
        <Outcomes outcomes={gone} />
        {answers}
        {note}
      </>
    );
  return (
    <>
      {note}
      <ol className="fy-topic__list" data-decisions="">
        {waiting.map(summary => {
          const itemTo = {
            to: hrefOf(summary.id),
            go: (to: string) => router?.navigate(to),
          };
          return (
            <Decision
              frees={ranking.frees.get(summary.id)}
              key={summary.id}
              onAnswered={onAnswered}
              onOutcome={onOutcome}
              outcomes={outcomes.filter(each => each.agenda === summary.id)}
              itemTo={itemTo}
              openIt={isOldAsk(summary, topic) ? itemTo : undefined}
              runtime={runtime}
              stamp={stamp}
              summary={summary}
              topic={topic}
            />
          );
        })}
      </ol>
      <Outcomes outcomes={gone} />
      {answers}
    </>
  );
}
