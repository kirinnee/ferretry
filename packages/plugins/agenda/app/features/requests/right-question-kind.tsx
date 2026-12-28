/**
 * THE ONE KIND THAT DRAWS A QUESTION WHOSE YES IS A RIGHT (owner, 28 Dec 2026, 1:18 PM: "its login AND perms -- all are requests"): a ferret that
 * waits to merge, to push, to run a GitHub command that stands at Ask me, or to use a tool is waiting for a Request, so it comes up in the
 * Requests window with its own buttons, not only as a line of the Agenda.
 *
 * It registers NO answer check and raises nothing. The question stays what it was: asked once, under its own key (the identity of exactly what
 * a yes lets through), with its one end. This kind only READS the open Requests of the named raisers (`isRightQuestion`: by raiser and key,
 * never by a word inside the raise) and DRAWS each with the buttons the question carries, the whole text, and how far each button reaches.
 * A press goes out the way every answer of this device goes: the same answer door, under the version this card SHOWED, so a question that has
 * been rewritten or has ended is refused and says so, and the daemon takes a yes that gives a right from a paired device alone.
 */
import { type BackgroundViewProps, type RequestCard, type RequestKind, useRegisterRequestKind } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { AsksChangedV2, isRightQuestion } from '@ferretry/core-asks/contract/v2';
import { useMemo, useState } from 'react';
import type { AskFull } from '../../../contract/index.ts';
import { type AgendaFleet, fleetIn } from '../../lib/agenda-fleet.ts';
import { type AnswerBody, askAnswers } from '../../lib/ask-answer.ts';
import { ME_REQUESTS_QUERY, readAsk, readAskPage, readAskTabs } from '../../lib/ask-find.ts';
import { type AskTabText, plainTitle } from '../../lib/ask-view.ts';
import { daemonId } from '../../lib/machine.ts';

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
export interface GiveAnswer {
  (ask: AskFull, body: AnswerBody): Promise<unknown>;
}

interface CardProps {
  readonly ask: AskFull;
  readonly tabs: readonly AskTabText[];
  readonly give: GiveAnswer;
  readonly onDone: () => void;
  readonly onRefresh: () => void;
}

/** The text of the question, whole: what the daemon wrote, and every tab it holds (a long command stands whole under its tab). */
function Words({ ask, tabs }: { readonly ask: AskFull; readonly tabs: readonly AskTabText[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-2" data-right-question-text="">
      <p className="m-0 max-h-64 min-w-0 overflow-y-auto whitespace-pre-wrap break-words text-ui text-fg">{ask.why}</p>
      {tabs.map(tab => (
        <details className="min-w-0" data-right-question-tab={tab.name} key={tab.name} open={tabs.length === 1}>
          <summary className="cursor-pointer text-cell text-muted">{tab.name}</summary>
          <pre className="m-0 mt-1 max-h-64 min-w-0 overflow-auto whitespace-pre-wrap break-words text-cell text-fg-soft">
            {tab.body}
          </pre>
        </details>
      ))}
    </div>
  );
}

/** One right question: its words, then each button the question carries with what that button reaches. */
export function RightQuestionCard({ ask, tabs, give, onDone, onRefresh }: CardProps) {
  const [sending, setSending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const answers = askAnswers(ask);
  const reach = (label: string): string | undefined => ask.options?.find(option => option.label === label)?.description;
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
      <Words ask={ask} tabs={tabs} />
      <ul aria-label="Your answers" className="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
        {answers.map(answer => (
          <li className="min-w-0" key={answer.key}>
            <Button
              busy={sending === answer.key}
              busyLabel="Sending…"
              className="min-h-[44px] w-full justify-start text-left"
              data-right-question-answer={answer.label}
              disabled={sending !== null}
              onClick={() => void press(answer.key, () => give(ask, answer.body('')))}
              type="button"
              variant={NO_LABELS.includes(answer.label) ? 'outline' : 'primary'}
            >
              {answer.label}
            </Button>
            {reach(answer.label) === undefined ? null : (
              <p
                className="m-0 mt-1 min-w-0 break-words text-cell leading-base text-muted"
                data-right-question-reach=""
              >
                {reach(answer.label)}
              </p>
            )}
          </li>
        ))}
      </ul>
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
      const rows = page.rows.filter(row => row.waiting === 'owner' && isRightQuestion(row)).slice(0, MOST_CARDS);
      const read = await Promise.allSettled(
        rows.map(async row => ({
          ask: await readAsk(client, row.id),
          tabs: await readAskTabs(client, row.id).catch((): readonly AskTabText[] => []),
        })),
      );
      return read.flatMap((each): RequestCard[] => {
        if (each.status !== 'fulfilled' || each.value.ask.state !== 'open') return [];
        const { ask, tabs } = each.value;
        return [
          {
            key: ask.id,
            ask: ask.id,
            pending: true,
            rank: RIGHT_RANK,
            raisedAt: ask.at,
            // The version of the words this card shows: a rewritten question is a new card, and its half second of dead buttons starts again.
            version: String(ask.version),
            title: plainTitle(ask.title),
            render: hooks => (
              <RightQuestionCard ask={ask} give={give} onDone={hooks.onDone} onRefresh={hooks.onRefresh} tabs={tabs} />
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
