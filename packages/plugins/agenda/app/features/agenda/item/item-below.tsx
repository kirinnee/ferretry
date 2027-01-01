/**
 * THE FOLDED PART UNDER AN ITEM (owner, 28 Dec 2026: "link/history too, i think instead of tabs, a collapsed field at the bottom (after the content) makes more
 * sense. its information ppl wanna know sometimes ONLY but should always be associated."): three folded lines under the content of every tab, always in
 * this order, each with its number: Tasks, Links, History. Closed at first. A line with nothing in it is not drawn; with all three empty nothing is drawn, and
 * no gap.
 *
 * Nothing here answers anything: no live button stands in the folded part. A press on a line opens it in place and brings its beginning into view; the
 * content above does not move. The Tasks line draws the Board's own row for each task (`reference:&`, `as: 'row'`); a machine with no Board shows the
 * task by its number. History is read only when it is opened (`ItemHistory`).
 */
import { linksText } from '@ferretry/core-asks/contract/v2';
import { type ReactNode, useId, useRef, useState } from 'react';
import type { AgendaRound } from '../../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../../lib/agenda-runtime.ts';
import type { FerretName } from '../../../lib/ferret-names.ts';
import { RendererView, WorkProse } from '../../../shell.ts';
import { useBringIntoView } from './bring-into-view.ts';
import { useFerretsWordsHere } from '../merge-cards-here.tsx';
import { answeredCount, ItemHistory } from './item-history.tsx';
import type { ItemTalkEntry } from '@ferretry/core-asks/contract/v2';
import './item-below.css';

/** The papers it is about, by name: one line each. */
const papersOf = ({ agenda }: AgendaRound): string =>
  linksText(
    (agenda.links.artifacts ?? []).map(paper => ({
      label: paper.title,
      target: paper.ref,
      meaning: `the ${paper.kind}`,
    })),
  );

/** The number on the History line, before it is opened: the item's own count of the talk, else how many answers its rounds hold. */
const historyNumber = (round: AgendaRound): number => {
  const talk = (round as { readonly talk?: unknown }).talk;
  return typeof talk === 'number' && Number.isInteger(talk) && talk >= 0 ? talk : answeredCount(round);
};

/** One folded line: a real button that says what it holds and how many, and the place it opens into. */
function Fold({
  name,
  label,
  count,
  children,
}: {
  readonly name: string;
  readonly label: string;
  readonly count: number;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const body = useId();
  const place = useRef<HTMLDivElement>(null);
  useBringIntoView(open, place);
  return (
    <div className="fy-item-below__fold" data-item-below-fold={name}>
      <button
        aria-controls={body}
        aria-expanded={open}
        className="fy-item-below__toggle"
        data-item-below-toggle=""
        onClick={() => setOpen(!open)}
        type="button"
      >
        <span className="fy-item-below__label">{label}</span>
        <span className="fy-item-below__count">{count}</span>
      </button>
      {open ? (
        <div className="fy-item-below__body" id={body} ref={place}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

export function ItemBelow({
  daemon,
  runtime,
  round,
  names,
  onShowInChat,
}: {
  readonly daemon: string;
  readonly runtime: AgendaRuntime;
  readonly round: AgendaRound;
  readonly names: ReadonlyMap<string, FerretName>;
  /** Goes to that message in the chat; absent: no "Show in the chat". */
  readonly onShowInChat?: ((entry: ItemTalkEntry) => void | boolean) | undefined;
}): ReactNode {
  const whose = useFerretsWordsHere();
  const tasks = round.agenda.links.tasks;
  const papers = papersOf(round);
  const papersCount = (round.agenda.links.artifacts ?? []).length;
  const talk = historyNumber(round);
  if (tasks.length === 0 && papersCount === 0 && talk === 0) return null;
  return (
    <div className="fy-item-below" data-item-below="">
      {tasks.length === 0 ? null : (
        <Fold count={tasks.length} label="Tasks" name="tasks">
          {tasks.map(task => (
            <div className="fy-item-below__task" data-item-below-task={task} key={task}>
              <RendererView
                daemon={daemon}
                fallback={`&${task}`}
                rendererKey="reference:&"
                value={{ id: task, as: 'row' }}
              />
            </div>
          ))}
        </Fold>
      )}
      {papersCount === 0 ? null : (
        <Fold count={papersCount} label="Links" name="links">
          <WorkProse docKey={`agenda:${round.id}:links`} text={papers} {...whose} />
        </Fold>
      )}
      {talk === 0 ? null : (
        <Fold count={talk} label="History" name="history">
          <ItemHistory names={names} onShowInChat={onShowInChat} round={round} runtime={runtime} />
        </Fold>
      )}
    </div>
  );
}
