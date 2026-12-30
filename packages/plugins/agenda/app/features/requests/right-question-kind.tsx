/**
 * THE ONE KIND THAT DRAWS A QUESTION WHOSE YES IS A RIGHT (owner, 28 Dec 2026, 1:18 PM: "its login AND perms -- all are requests"): a ferret that
 * waits to merge, to push, to run a GitHub command that stands at Ask me, or to use a tool is waiting for a Request, so it comes up in the
 * Requests window with its own buttons, not only as a line of the Agenda.
 *
 * It registers NO answer check and raises nothing. The question stays what it was: asked once, under its own key (the identity of exactly what
 * a yes lets through), with its one end. This kind only READS the open Requests of the named raisers (`isRightQuestionRow`: by raiser and key,
 * never by a word inside the raise) and DRAWS each with the buttons the question carries, the whole text, and how far each button reaches.
 * A press goes out the way every answer of this device goes: the same answer door, under the version this card SHOWED, so a question that has
 * been rewritten or has ended is refused and says so, and the daemon takes a yes that gives a right from a paired device alone.
 *
 * A MERGE is pressed on the box of Pull requests, as on the question's own page and by the same rules (`merge-question.tsx`): Merge or Yes, never
 * both offered at once from the start, never neither. A push has no box and keeps its words with Yes and No.
 */
import {
  type BackgroundViewProps,
  NOT_HERE_WORDS,
  controlState,
  LinkPlaceProvider,
  RequestButtons,
  type RequestCard,
  type RequestKind,
  type RequestSurface,
  useRegisterRequestKind,
  useStillReading,
  useViewPlace,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { answerTone, AsksChangedV2, isRightQuestionRow } from '@ferretry/core-asks/contract/v2';
import { useMemo, useRef, useState } from 'react';
import type { AskFull } from '../../../contract/index.ts';
import {
  isMoreTab,
  NO_LABELS,
  OfferedNames,
  READ_FIRST_WORDS,
  TEXT_UNREAD_WORDS,
  useAllowedText,
} from './allowed-text.tsx';
import { DaemonResponseError } from '../../lib/agenda-call.ts';
import { type AgendaFleet, fleetIn } from '../../lib/agenda-fleet.ts';
import { SESSION_AGENDA_ACT } from '../../lib/agenda-wire.ts';
import { readAgendaRound } from '../../lib/agenda-round.ts';
import { type AnswerBody, askAnswers, ferretOf } from '../../lib/ask-answer.ts';
import { ME_REQUESTS_QUERY, readAsk, readAskPage, readAskTabs } from '../../lib/ask-find.ts';
import { type AskTabText, plainTitle } from '../../lib/ask-view.ts';
import { useAgendaLinks } from '../../lib/agenda-links.ts';
import { daemonId } from '../../lib/machine.ts';
import { yesWords } from '../../lib/yes-end.ts';
import { yesSays } from '../../lib/yes-says.ts';
import { type WayPage, waysOf } from '../agenda/ask-renderers.tsx';
import { NoticeWays } from '../agenda/item/notice-ways.tsx';
import { mergeWordsBeside, useMergeQuestion } from '../agenda/merge-question.tsx';

/** A decided card stays this long to say what was sent, then the window leaves by itself when nothing else waits. */
const DECIDED_STAYS_MS = 3_000;

/** What a decided card says in place of its buttons. */
export const sentWords = (label: string): string => `Sent: ${label}`;

/** The longest the window waits for the one more read that tells which page a question is about: a slow read leaves the card as it was. */
const WAY_READ_MS = 3_000;

/**
 * The pages of Settings a question is about, for the card of the window: only a question Logins raised itself with no key (the sign-in asked for ahead
 * of time) has any, and which it is the Request's own problem key tells, so ONE more read, for that row alone. A read that fails or is slow gives no way
 * (the card stands whole, as it was); a Request that ended while it was read gives `null`, so no way is drawn on a card that is gone.
 */
const waysBeside = async (
  client: Parameters<typeof readAgendaRound>[0],
  ask: AskFull,
): Promise<readonly WayPage[] | null> => {
  if (ask.raiser !== 'logins' || ask.raisedBy !== 'daemon' || (ask.raiseKey ?? null) !== null) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const round = await Promise.race([
      readAgendaRound(client, ask.id),
      new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), WAY_READ_MS);
      }),
    ]);
    if (round === undefined) return [];
    if (round.state !== 'open') return null;
    return waysOf({
      raiser: ask.raiser,
      raisedBy: ask.raisedBy,
      raiseKey: ask.raiseKey,
      problemKey: round.request?.problemKey,
    });
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
};

/** The most questions one machine's window lists; a longer list is cut here, and the rest are still on their own pages. */
export const MOST_CARDS = 100;

/** How many questions are read whole at the same time: a long list is read a few at a time, never all at once. */
const READ_AT_ONCE = 4;

/** What the daemon said when it did not take an answer, in its own words. */
const refusedWords = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that answer.';

/** How the card sends one answer: the fleet's, so the outbox and the lists of this device keep one account of it. */
export type GiveAnswer = (ask: AskFull, body: AnswerBody) => Promise<unknown>;

interface CardProps {
  readonly daemon: string;
  readonly surface?: RequestSurface | undefined;
  readonly ask: AskFull;
  readonly tabs: readonly AskTabText[];
  /** False: the tabs could not be read, and the question's whole text stands in them (a long command): nothing can be allowed over it. */
  readonly tabsRead?: boolean;
  readonly give: GiveAnswer;
  /** False: this device may read the question and not answer it. */
  readonly mayAnswer?: boolean;
  readonly onDone: (only?: 'yes') => void;
  readonly onRefresh: () => void;
  /** The pages of Settings the question is about, read BEFORE the card is drawn (none: the card is what it was). */
  readonly ways?: readonly WayPage[];
  /** Puts the window off, so a page it sends the person to stays in sight (the window alone gives it). */
  readonly later?: (() => void) | undefined;
}

/** One right question: its words, then each button the question carries with what that button reaches. */
export function RightQuestionCard({
  daemon,
  ask,
  tabs,
  tabsRead = true,
  surface,
  give,
  mayAnswer = true,
  onDone,
  onRefresh,
  ways = [],
  later,
}: CardProps) {
  // On an item the answers stand at its bottom, away from the box: Merge stands there with No, in one row. Everywhere else the box draws its own button.
  const merge = useMergeQuestion(
    daemon,
    ask,
    mayAnswer,
    surface === 'item' ? { onMerged: () => onDone('yes') } : undefined,
  );
  const mergeAct = merge.act;
  useStillReading(merge.reads);
  /** While the box offers the merge it says all of it, read from GitHub; a Yes needs the question's own words, read to their end. */
  const wordsStand = !merge.holdsYes || tabs.some(tab => !isMoreTab(tab));
  const beside = !merge.holdsYes && merge.tells ? mergeWordsBeside(ask.title, ask.why, merge.stand) : undefined;
  const [sending, setSending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The answer that was taken: once it was, nothing is left to press and the card says what was sent. */
  const [sent, setSent] = useState<string | null>(null);
  /** A button that allows waits for the whole text to be read AND seen to its end; the one that gives nothing never waits. */
  const { seen, stays, allowed, words, lead } = useAllowedText(ask, tabs, tabsRead);
  const now = useRef(Date.now()).current;
  const answers = askAnswers(ask).filter(answer => !merge.holdsYes || answer.label !== 'Yes');
  const right = { raiser: ask.raiser, raiseKey: ask.raiseKey };
  const details = new Map((ask.options ?? []).map(option => [option.label, yesWords(right, option, now)]));
  const strong = answers.find(answer => !NO_LABELS.includes(answer.label));
  const press = async (key: string, label: string, send: () => Promise<unknown>): Promise<void> => {
    if (sending !== null || sent !== null) return;
    setSending(key);
    setNotice(null);
    try {
      await send();
      setSent(label);
      onDone();
    } catch (failure) {
      // A question that moved, ended or may not be answered from here says so; the list is read again, so a rewritten one is shown anew.
      setNotice(refusedWords(failure));
      onRefresh();
    } finally {
      setSending(null);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-3" data-right-question={ask.id}>
      {merge.card === undefined ? null : (
        // The daemon says of its own question whom it is ABOUT, not from whom it is.
        <LinkPlaceProvider ferret={ferretOf(ask)}>
          <div className="min-w-0" data-right-question-merge="">
            {merge.card}
          </div>
        </LinkPlaceProvider>
      )}
      {beside === undefined ? null : (
        <p className="m-0 min-w-0 break-words text-ui" data-right-question-beside="">
          {beside.line}
        </p>
      )}
      {wordsStand ? words : null}
      {tabsRead || !wordsStand ? null : (
        <div className="flex min-w-0 flex-wrap items-center gap-2" data-right-question-unread="">
          <p className="m-0 min-w-0 break-words text-ui text-err" role="alert">
            {TEXT_UNREAD_WORDS}
          </p>
          <Button data-right-question-retry="" onClick={onRefresh} type="button" variant="secondary">
            Try again
          </Button>
        </div>
      )}
      {sent === null ? null : (
        <p className="m-0 min-w-0 break-words text-ui text-muted" data-right-question-sent="" role="status">
          {sentWords(sent)}
        </p>
      )}
      {mayAnswer ? null : (
        <p className="m-0 min-w-0 break-words text-ui text-muted" data-right-question-not-here="">
          {NOT_HERE_WORDS}
        </p>
      )}
      {mayAnswer ? null : <OfferedNames names={answers.map(answer => yesSays(ask, answer.label, beside?.yes))} />}
      {sent === null && (surface === undefined || surface === 'window') ? (
        // Drawn here only: the item page and the chat draw their own, so it never stands twice.
        <NoticeWays daemon={daemon} onFollow={later} pages={ways} />
      ) : null}
      {sent !== null || !mayAnswer ? null : (
        <RequestButtons
          // Said beside the buttons it holds, wherever they stand.
          note={
            wordsStand && tabsRead && !seen && !stays ? (
              // A way, never an answer: the card does not count it as a press on it.
              <button
                className="fy-inline-action"
                data-reach="up"
                data-request-look=""
                data-right-question-gate=""
                onClick={lead}
                type="button"
              >
                {READ_FIRST_WORDS}
              </button>
            ) : null
          }
          says={
            notice === null ? null : (
              <p className="m-0 min-w-0 break-words text-ui text-err" data-right-question-notice="" role="alert">
                {notice}
              </p>
            )
          }
        >
          {look => (
            <>
              <ul aria-label="Your answers" className="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
                {look === undefined ? null : (
                  <li className="grid min-w-0" key="look">
                    {look}
                  </li>
                )}
                {mergeAct === undefined || look !== undefined ? null : (
                  <li className="min-w-0">
                    <Button
                      className="min-h-[44px] w-full justify-start text-left"
                      data-right-question-merge-act=""
                      disabled={mergeAct.held}
                      onClick={mergeAct.press}
                      type="button"
                      variant="primary"
                    >
                      {mergeAct.label}
                    </Button>
                  </li>
                )}
                {answers
                  .filter(answer => look === undefined || NO_LABELS.includes(answer.label))
                  .map(answer => {
                    const gives = NO_LABELS.includes(answer.label);
                    const tone = answerTone(right, answer.label);
                    const says = yesSays(ask, answer.label, beside?.yes);
                    return (
                      <li className="min-w-0" key={answer.key}>
                        <Button
                          busy={sending === answer.key}
                          busyLabel="Sending…"
                          className="min-h-[44px] w-full justify-start text-left"
                          data-request-at-once={gives ? '' : undefined}
                          data-right-question-answer={answer.label}
                          data-right-question-strong={answer === strong && tone !== 'danger' ? '' : undefined}
                          data-right-question-tone={tone}
                          disabled={
                            sending !== null || (!gives && !allowed) || (merge.yesWaits && answer.label === 'Yes')
                          }
                          onClick={() => void press(answer.key, says, () => give(ask, answer.body('')))}
                          type="button"
                          variant={tone === 'danger' ? 'destructive' : answer === strong ? 'primary' : 'secondary'}
                        >
                          {says}
                        </Button>
                        {details.get(answer.label) === undefined ? null : (
                          <p
                            className="m-0 mt-1 min-w-0 break-words text-cell leading-base text-muted"
                            data-right-question-reach=""
                          >
                            {details.get(answer.label)}
                          </p>
                        )}
                      </li>
                    );
                  })}
              </ul>
            </>
          )}
        </RequestButtons>
      )}
    </div>
  );
}

/** Said on the small card of a question that could not be read whole (a failed read, a shape this app does not know). */
export const COULD_NOT_READ_WORDS = "Couldn't read this request. Try again.";

/**
 * The small card of a question whose whole read failed: it stands from its LIST ROW (its title and number), says it could not be read and
 * offers nothing that allows. Outside the window it is no card at all (it carries no `anywhere`): the way to its page stands there.
 */
export function UnreadRightQuestion({
  ask,
  daemon,
  ferret,
  onRefresh,
}: {
  readonly ask: string;
  readonly daemon: string;
  /** The ferret that asked: with it the question's own page can be named. */
  readonly ferret?: string | undefined;
  readonly onRefresh: () => void;
}) {
  const links = useAgendaLinks();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-right-question-unreadable={ask}>
      <p className="m-0 min-w-0 break-words text-ui text-err" role="alert">
        {COULD_NOT_READ_WORDS}
      </p>
      <Button data-right-question-retry="" onClick={onRefresh} type="button" variant="secondary">
        Try again
      </Button>
      {/* A question that never reads can else be neither read nor refused here: its own page can. */}
      {ferret === undefined ? null : (
        <a className="kt-btn" data-right-question-page="" href={links.ask(daemonId(daemon), ferret, ask)}>
          Open its page
        </a>
      )}
    </div>
  );
}

/** Runs the jobs a few at a time and gives their results in order. */
async function inGroups<T, R>(items: readonly T[], size: number, job: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let at = 0; at < items.length; at += size) out.push(...(await Promise.all(items.slice(at, at + size).map(job))));
  return out;
}

/** The kind over one machine's client: the open Requests of the named raisers, each read whole. */
export function rightQuestionKind(
  daemon: string,
  client: BackgroundViewProps['client'],
  fleet: AgendaFleet,
  mayAnswer = true,
): RequestKind {
  const give: GiveAnswer = (ask, body) => fleet.answers.give(daemonId(daemon), ask, body);
  /** The tabs read by question and version: a question that did not change is not read twice. Only the ones listed last stay. */
  let tabsKept = new Map<string, readonly AskTabText[]>();
  return {
    // Only the LIST failing throws (the host then keeps what it showed). One question that cannot be read stands as a small card from its row.
    list: async () => {
      // Asks for as many rows as it lists: the default page of 25 would make MOST_CARDS only a word.
      const { page } = await readAskPage(client, { ...ME_REQUESTS_QUERY, limit: MOST_CARDS });
      const rows = page.rows.filter(row => row.waiting === 'owner' && isRightQuestionRow(row)).slice(0, MOST_CARDS);
      const keptNow = new Map<string, readonly AskTabText[]>();
      const cards = await inGroups(rows, READ_AT_ONCE, async (row): Promise<RequestCard | null> => {
        const unread = (): RequestCard => ({
          key: row.id,
          ask: row.id,
          pending: true,
          // Its row often says only whom it is about (a program's own question).
          ...(ferretOf(row) === undefined ? {} : { from: ferretOf(row) as string }),
          ...(mayAnswer ? {} : { notHere: true as const }),
          raisedAt: row.at,
          version: 'unread',
          title: plainTitle(row.title),
          render: hooks => (
            <UnreadRightQuestion ask={row.id} daemon={daemon} ferret={ferretOf(row)} onRefresh={hooks.onRefresh} />
          ),
        });
        let ask: AskFull;
        try {
          ask = await readAsk(client, row.id);
        } catch (failure) {
          // Only "there is no such question" leaves it out; a failed read or a shape this app does not know is still a request that waits.
          return failure instanceof DaemonResponseError && failure.status === 404 ? null : unread();
        }
        if (ask.state !== 'open') return null;
        const way = await waysBeside(client, ask);
        if (way === null) return null;
        const held = tabsKept.get(`${ask.id}@${String(ask.version)}`);
        let tabs: readonly AskTabText[] = held ?? [];
        let tabsRead = held !== undefined;
        if (held === undefined) {
          try {
            tabs = await readAskTabs(client, row.id);
            tabsRead = true;
          } catch {
            tabsRead = false;
          }
        }
        if (tabsRead) keptNow.set(`${ask.id}@${String(ask.version)}`, tabs);
        return {
          key: ask.id,
          ask: ask.id,
          pending: true,
          // Words and buttons alone: no field, no value and no code, so it may stand whole in a chat and on an item too.
          anywhere: true,
          ...(ferretOf(ask) === undefined ? {} : { from: ferretOf(ask) as string }),
          ...(mayAnswer ? {} : { notHere: true as const }),
          raisedAt: ask.at,
          // The version of the words this card shows: a rewritten question is a new card, and its half second of dead buttons starts again.
          version: `${String(ask.version)}${tabsRead ? '' : '-unread'}`,
          title: plainTitle(ask.title),
          // A decided card says what was sent and leaves by itself, so the window does not stand over the page on a question already answered.
          leaveAfterMs: DECIDED_STAYS_MS,
          render: hooks => (
            <RightQuestionCard
              ask={ask}
              daemon={daemon}
              surface={hooks.surface}
              give={give}
              mayAnswer={mayAnswer}
              onDone={hooks.onDone}
              onRefresh={hooks.onRefresh}
              later={hooks.later}
              tabs={tabs}
              tabsRead={tabsRead}
              ways={way}
            />
          ),
        };
      });
      tabsKept = keptNow;
      return cards.filter((card): card is RequestCard => card !== null);
    },
    subscribe: changed => client.subscribe?.(AsksChangedV2, changed) ?? (() => undefined),
  };
}

/** The host view over the half's fleet, mounted once per paired machine: it registers the kind and draws nothing. */
export function rightQuestionHost(holder: object) {
  const fleet = fleetIn(holder);
  return function RightQuestionHost({ daemon, client }: BackgroundViewProps): null {
    const place = useViewPlace();
    const mayAnswer = place === null || controlState(place.authorityOf(SESSION_AGENDA_ACT)).shown;
    const kind = useMemo(() => rightQuestionKind(daemon, client, fleet, mayAnswer), [daemon, client, mayAnswer]);
    useRegisterRequestKind(daemon, 'right-question', kind);
    return null;
  };
}
