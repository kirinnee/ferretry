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
  LinkPlaceProvider,
  Markdown,
  RequestButtons,
  type RequestCard,
  type RequestKind,
  type RequestSurface,
  ShownWhole,
  useRegisterRequestKind,
} from '@ferretry/app';
import { Button, ReadToEnd } from '@ferretry/app/ui';
import {
  answerTone,
  AsksChangedV2,
  isRightQuestionRow,
  GH_QUESTION_KEY,
  MERGE_QUESTION_KEY,
} from '@ferretry/core-asks/contract/v2';
import { useMemo, useRef, useState } from 'react';
import type { AskFull } from '../../../contract/index.ts';
import { type AgendaFleet, fleetIn } from '../../lib/agenda-fleet.ts';
import { type AnswerBody, askAnswers, ferretOf } from '../../lib/ask-answer.ts';
import { ME_REQUESTS_QUERY, readAsk, readAskPage, readAskTabs } from '../../lib/ask-find.ts';
import { type AskTabText, plainTitle } from '../../lib/ask-view.ts';
import { daemonId } from '../../lib/machine.ts';
import { yesWords } from '../../lib/yes-end.ts';
import { mergeWordsBeside, useMergeQuestion } from '../agenda/merge-question.tsx';

/** After a code and the grants, before the held settings: a ferret is held up by it. */
const RIGHT_RANK = 0.6;

/** The most questions one machine's window reads at once; the rest are still on their own pages. */
const MOST_CARDS = 20;

/** The label that gives nothing: drawn calm, never as the first choice. */
const NO_LABELS: readonly string[] = ['No', 'no', 'Reject'];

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
  readonly onDone: () => void;
  readonly onRefresh: () => void;
}

/** What stands in place of the buttons that allow while the whole text is not in hand. */
export const READ_FIRST_WORDS = 'Read to the end first';
export const TEXT_UNREAD_WORDS = 'The whole text could not be read. Try again.';

/** A tab that only tells more about the question stays folded; every other tab holds what is allowed and stands open, inside the text. */
const isMoreTab = (tab: AskTabText): boolean => /^more\b/iu.test(tab.name.trim());

/**
 * A tab's text carries its own fence (three back-ticks above and below the command): for the eye only that first and last line go, so the
 * command stands as written. The first line goes only when nothing but the fence and one word of a language stands on it; any other text is shown as it is.
 */
export const unfenced = (body: string): string => {
  const lines = body.split('\n');
  const first = lines[0] ?? '';
  const last = lines[lines.length - 1] ?? '';
  return lines.length >= 2 && /^\s*```[\w+#.-]{0,20}\s*$/u.test(first) && /^\s*```\s*$/u.test(last)
    ? lines.slice(1, -1).join('\n')
    : body;
};

/** What a person must have seen before a yes: the words, then every tab that holds what is allowed (More about this may stay folded). */
export const allowedText = (ask: AskFull, tabs: readonly AskTabText[]): string =>
  [ask.why, ...tabs.filter(tab => !isMoreTab(tab)).map(tab => `${tab.name}\n${tab.body}`)].join('\n\n');

/** One question's text, whole, in the app's ONE box that says when its end was in sight. */
function Words({
  ask,
  text,
  tabs,
  onRead,
  onShown,
}: {
  readonly ask: AskFull;
  readonly text: string;
  readonly tabs: readonly AskTabText[];
  readonly onRead: (isRead: boolean) => void;
  readonly onShown: (whole: boolean) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2" data-right-question-text="">
      {/* One box per text: a new text is a new box, so it is read again. */}
      <ReadToEnd key={text} label="What you are asked to allow" onRead={onRead} text={text}>
        {/* The question's words are Markdown, drawn as the page draws them; only a command and its files stand in plain letters. */}
        <div className="flex min-w-0 flex-col gap-2 whitespace-normal font-sans text-ui">
          {/* Words that are not the daemon's (a title, a reason, a description) can hide an address behind a name: the page looks at what stands there, and a yes waits for its word. */}
          <ShownWhole onShown={onShown} written={ask.why}>
            <Markdown text={ask.why} />
          </ShownWhole>
          {tabs
            .filter(tab => !isMoreTab(tab))
            .map(tab => (
              <section className="min-w-0" data-right-question-tab={tab.name} key={tab.name}>
                <h4 className="m-0 text-cell text-muted">{tab.name}</h4>
                <pre className="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words font-mono text-cell text-fg-soft">
                  {unfenced(tab.body)}
                </pre>
              </section>
            ))}
        </div>
      </ReadToEnd>
      {tabs.filter(isMoreTab).map(tab => (
        <details className="min-w-0" data-right-question-tab={tab.name} key={tab.name}>
          <summary className="cursor-pointer text-cell text-muted">{tab.name}</summary>
          <pre className="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words text-cell text-fg-soft">{tab.body}</pre>
        </details>
      ))}
    </div>
  );
}

const PLAIN_YES: readonly string[] = ['Yes', 'Allow once'];
const OF_A_PULL = new RegExp(`^${MERGE_QUESTION_KEY}[0-9a-f]{24}:`, 'u');
/** Git accounts writes this line under a push, and nobody else can write under its question. */
const PUSH_LINE = /^- A direct push, with no pull request, in /mu;

/**
 * What the button of the plain yes says: what it allows (owner's wish, 28 Dec 2026). Known by who asks and by the key, never by the title; what is SENT stays the
 * option the question carries. A merge keeps its "Yes": beside the box it says what a Yes does then. A question that does not prove what it is keeps its word.
 */
export const yesSays = (ask: Pick<AskFull, 'raiser' | 'raiseKey' | 'why'>, label: string): string => {
  const { raiser, raiseKey = '', why = '' } = ask;
  if (!PLAIN_YES.includes(label)) return label;
  if (raiser === 'tools' && raiseKey.startsWith('tool-ask:')) return 'Allow this tool';
  if (raiser !== 'git-accounts') return label;
  if (raiseKey.startsWith(GH_QUESTION_KEY)) return 'Allow this command';
  return raiseKey.startsWith(MERGE_QUESTION_KEY) && !OF_A_PULL.test(raiseKey) && PUSH_LINE.test(why)
    ? 'Allow this push'
    : label;
};

/** One right question: its words, then each button the question carries with what that button reaches. */
export function RightQuestionCard({ daemon, ask, tabs, tabsRead = true, surface, give, onDone, onRefresh }: CardProps) {
  // On an item the answers stand at its bottom, away from the box: Merge stands there with No, in one row. Everywhere else the box draws its own button.
  const merge = useMergeQuestion(daemon, ask, true, surface === 'item' ? { onMerged: onDone } : undefined);
  const mergeAct = merge.act;
  /** While the box offers the merge it says all of it, read from GitHub; a Yes needs the question's own words, read to their end. */
  const wordsStand = !merge.holdsYes || tabs.some(tab => !isMoreTab(tab));
  const beside = !merge.holdsYes && merge.tells ? mergeWordsBeside(ask.title, ask.why, merge.stand)?.line : undefined;
  const [sending, setSending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const text = allowedText(ask, tabs);
  /** The text that was read to its end: a different text is not read, whatever was seen before it. */
  const [readText, setReadText] = useState<string | null>(null);
  const seen = readText === text;
  /** Whether the page shows every sign of the question's words (a link that hides its address is shown as code instead). */
  const [whole, setWhole] = useState(false);
  const now = useRef(Date.now()).current;
  const answers = askAnswers(ask).filter(answer => !merge.holdsYes || answer.label !== 'Yes');
  const right = { raiser: ask.raiser, raiseKey: ask.raiseKey };
  const details = new Map((ask.options ?? []).map(option => [option.label, yesWords(right, option, now)]));
  /** A button that allows waits for the whole text to be read AND seen to its end; the one that gives nothing never waits. */
  const allowed = tabsRead && seen && whole;
  const strong = answers.find(answer => !NO_LABELS.includes(answer.label));
  const press = async (key: string, send: () => Promise<unknown>): Promise<void> => {
    if (sending !== null) return;
    setSending(key);
    setNotice(null);
    try {
      await send();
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
        <LinkPlaceProvider ferret={ask.from}>
          <div className="min-w-0" data-right-question-merge="">
            {merge.card}
          </div>
        </LinkPlaceProvider>
      )}
      {beside === undefined ? null : (
        <p className="m-0 min-w-0 break-words text-ui" data-right-question-beside="">
          {beside}
        </p>
      )}
      {wordsStand ? (
        <Words
          ask={ask}
          onShown={setWhole}
          onRead={isRead => setReadText(before => (isRead ? text : before === text ? null : before))}
          tabs={tabs}
          text={text}
        />
      ) : null}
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
      {wordsStand && tabsRead && !seen ? (
        <p className="m-0 min-w-0 text-cell text-muted" data-right-question-gate="">
          {READ_FIRST_WORDS}
        </p>
      ) : null}
      <RequestButtons>
        <ul aria-label="Your answers" className="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
          {mergeAct === undefined ? null : (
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
          {answers.map(answer => {
            const gives = NO_LABELS.includes(answer.label);
            const tone = answerTone(right, answer.label);
            return (
              <li className="min-w-0" key={answer.key}>
                <Button
                  busy={sending === answer.key}
                  busyLabel="Sending…"
                  className="min-h-[44px] w-full justify-start text-left"
                  data-right-question-answer={answer.label}
                  data-right-question-strong={answer === strong && tone !== 'danger' ? '' : undefined}
                  data-right-question-tone={tone}
                  disabled={sending !== null || (!gives && !allowed) || (merge.yesWaits && answer.label === 'Yes')}
                  onClick={() => void press(answer.key, () => give(ask, answer.body('')))}
                  type="button"
                  variant={tone === 'danger' ? 'destructive' : answer === strong ? 'primary' : 'secondary'}
                >
                  {yesSays(ask, answer.label)}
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
      </RequestButtons>
      {notice === null ? null : (
        <p className="m-0 min-w-0 break-words text-ui text-err" data-right-question-notice="" role="alert">
          {notice}
        </p>
      )}
    </div>
  );
}

/** The kind over one machine's client: the open Requests of the named raisers, each read whole. */
export function rightQuestionKind(
  daemon: string,
  client: BackgroundViewProps['client'],
  fleet: AgendaFleet,
): RequestKind {
  const give: GiveAnswer = (ask, body) => fleet.answers.give(daemonId(daemon), ask, body);
  return {
    list: async () => {
      const { page } = await readAskPage(client, ME_REQUESTS_QUERY);
      const rows = page.rows.filter(row => row.waiting === 'owner' && isRightQuestionRow(row)).slice(0, MOST_CARDS);
      const read = await Promise.allSettled(
        rows.map(async row => ({
          ask: await readAsk(client, row.id),
          ...(await readAskTabs(client, row.id).then(
            (tabs): { readonly tabs: readonly AskTabText[]; readonly tabsRead: boolean } => ({ tabs, tabsRead: true }),
            (): { readonly tabs: readonly AskTabText[]; readonly tabsRead: boolean } => ({ tabs: [], tabsRead: false }),
          )),
        })),
      );
      return read.flatMap((each): RequestCard[] => {
        if (each.status !== 'fulfilled' || each.value.ask.state !== 'open') return [];
        const { ask, tabs, tabsRead } = each.value;
        return [
          {
            key: ask.id,
            ask: ask.id,
            pending: true,
            // Words and buttons alone: no field, no value and no code, so it may stand whole in a chat and on an item too.
            anywhere: true,
            ...(ferretOf(ask) === undefined ? {} : { from: ferretOf(ask) as string }),
            rank: RIGHT_RANK,
            raisedAt: ask.at,
            // The version of the words this card shows: a rewritten question is a new card, and its half second of dead buttons starts again.
            version: `${String(ask.version)}${tabsRead ? '' : '-unread'}`,
            title: plainTitle(ask.title),
            render: hooks => (
              <RightQuestionCard
                ask={ask}
                daemon={daemon}
                surface={hooks.surface}
                give={give}
                onDone={hooks.onDone}
                onRefresh={hooks.onRefresh}
                tabs={tabs}
                tabsRead={tabsRead}
              />
            ),
          },
        ];
      });
    },
    subscribe: changed => client.subscribe?.(AsksChangedV2, changed) ?? (() => undefined),
  };
}

/** The host view over the half's fleet, mounted once per paired machine: it registers the kind and draws nothing. */
export function rightQuestionHost(holder: object) {
  const fleet = fleetIn(holder);
  return function RightQuestionHost({ daemon, client }: BackgroundViewProps): null {
    const kind = useMemo(() => rightQuestionKind(daemon, client, fleet), [daemon, client]);
    useRegisterRequestKind(daemon, 'right-question', kind);
    return null;
  };
}
