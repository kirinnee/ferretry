/**
 * A FERRET'S OWN OPEN ASKS, above its composer: the asks of the ferret whose chat this is (the slot's `subject`), each
 * with its answer controls. Another ferret's asks are never read here — only this ferret's board is.
 *
 * With the Agenda plugin on, Agenda draws the ferret's asks (its line above the composer and its tab), so this view draws
 * nothing of asks: the owner never sees two copies. It draws nothing too while there is nothing to answer.
 *
 * It leaves out the ask a ferret's wait on a permission prompt or a harness dialog raised: the chat has that card already
 * (the harness's own), and a second one saying the same is noise. The Inbox keeps it.
 *
 * "Rules you gave" (`RulesPanel`) is the ferret's standing rules from the owner: drawn here with Agenda on AND off, because a rule
 * is not an ask and Agenda does not draw it; it draws nothing while there are none.
 */
import { useAppHook, useHarnessPromptCards } from '@ferretry/app';
import { AGENDA_PLUGIN, AGENDA_PROVIDES } from './agenda-on.ts';
import { readBoard, type AsksClient } from './asks-api.ts';
import { AsksList } from './asks-list.tsx';
import {
  harnessCardShowsAsk,
  harnessPromptIdOfAsk,
  harnessPromptKindOfAsk,
  type ShownHarnessCards,
} from '../../../contract/v2/index.ts';
import type { WaitingAsk } from './asks-model.ts';
import { RulesPanel } from './rules-panel.tsx';
import { QuestionList } from './question-list.tsx';
import { useAsks } from './use-asks.ts';
import { useQuestions } from './use-questions.ts';

export interface FerretAsksPanelProps {
  readonly client: AsksClient;
  readonly daemon: string | undefined;
  readonly ferret: string;
}

export function FerretAsksPanel({ client, daemon, ferret }: FerretAsksPanelProps) {
  const agendaOn = useAppHook(daemon, AGENDA_PROVIDES, AGENDA_PLUGIN) !== undefined;
  // The harness's own cards actually shown in this chat right now (its plugin reports them).
  const cards = useHarnessPromptCards(ferret);
  return (
    <>
      <RulesPanel client={client} ferret={ferret} />
      {agendaOn ? null : <Waiting cards={cards} client={client} ferret={ferret} />}
    </>
  );
}

function Waiting({
  cards,
  client,
  ferret,
}: {
  readonly cards: ShownHarnessCards;
  readonly client: AsksClient;
  readonly ferret: string;
}) {
  const view = useAsks(client, async quiet => {
    const read = await readBoard(client, { id: ferret, name: ferret }, { quiet });
    return {
      asks: read.asks,
      unread: read.unreadable === 0 ? [] : [`${String(read.unreadable)} items this app cannot read`],
    };
  });
  const questions = useQuestions(client, { ferret });
  // A ferret parked on a permission prompt or a harness dialog has that card in its chat while the card is shown there; its
  // ask stays in the Inbox, and stays here whenever the card is not shown (plugin off or blocked, prompt unreadable).
  const shown = (asks: readonly WaitingAsk[]): readonly WaitingAsk[] =>
    asks.filter(
      ask =>
        !harnessCardShowsAsk({ kind: harnessPromptKindOfAsk(ask.item), id: harnessPromptIdOfAsk(ask.item) }, cards),
    );
  // Nothing to answer: the chat is the chat, with no empty box above its composer.
  const { read } = view;
  const noAsks =
    read.status === 'loading' || (read.status === 'ready' && shown(read.asks).length === 0 && read.unread.length === 0);
  const noQuestions =
    questions.read.status === 'loading' || (questions.read.status === 'ready' && questions.read.questions.length === 0);
  if (noAsks && noQuestions) return null;
  return (
    <section
      aria-label="Waiting on you"
      className="flex max-h-[50vh] min-w-0 flex-col gap-3 overflow-y-auto p-4"
      data-ferret-asks={ferret}
    >
      <QuestionList asksToo={read.status === 'confirm'} pinned view={questions} />
      {noAsks ? null : <AsksList asks={shown} empty="" view={view} />}
    </section>
  );
}
