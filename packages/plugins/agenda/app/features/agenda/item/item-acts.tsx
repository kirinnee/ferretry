/**
 * THE BUTTONS OF AN ITEM'S ACTS (`lib/item-acts.ts`). ONE act: its button is the bottom button of the item. SEVERAL: each stands at the foot of its own tab, and the
 * tab "To do" lists them and ticks itself. A button does only what stood on the screen: before that it is the way there ("Read the spec").
 */
import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react';
import { END_LOOKS, END_STAYS_MS, holdsDrawing, lastLineInSight, whenEndStands } from '@ferretry/app';
import type { SpecSeen } from '../../../../contract/slots.ts';
import type { ActState, ActsOnPage } from '../../../hooks/use-item-acts.ts';
import type { AgendaRuntime } from '../../../lib/agenda-runtime.ts';
import { actEnd, actName, actNoun, type ItemAct } from '../../../lib/item-acts.ts';
import { Button } from '../../../shell.ts';
import { useAgendaRound } from '../agenda-round.tsx';
import type { AskChoice } from '../ask-need.tsx';
import { AskSection } from '../ask-section.tsx';
import { MergeCardsHere } from '../merge-cards-here.tsx';
import './item-acts.css';

const RESTS = 'You wrote something. Your ferret reads it first.';

/** The tab of the thing an act is about, as the item names it. */
export type OpenAct = (act: ItemAct) => void;

/** What stands beside the button of an act: why it is off, or what came of the last press. */
function ActLine({ act, acts }: { readonly act: ItemAct; readonly acts: ActsOnPage }) {
  const { refused, stands } = acts.stateOf(act);
  const words =
    refused ??
    (act.state === 'open' && stands === 'changed'
      ? `This ${actNoun(act)} is being rewritten. The button comes back with the new version.`
      : act.state === 'open' && stands === 'no'
        ? `The board takes no yes for this ${actNoun(act)} now. Its task says why.`
        : undefined);
  return words === undefined ? null : (
    <p className="fy-act__line" data-act-line={act.thing} role={refused === undefined ? 'status' : 'alert'}>
      {words}
    </p>
  );
}

/** It rests, or it is over: the words in place of its button. */
function ActRestsOrEnded({ act, acts }: { readonly act: ItemAct; readonly acts: ActsOnPage }) {
  if (act.state === 'resting')
    return (
      <div className="fy-act__rest" data-act-rests={act.thing}>
        <p className="fy-act__line" role="status">
          {RESTS}
        </p>
        {acts.may ? (
          <Button
            busy={acts.stateOf(act).pressing === 'show'}
            data-act-show=""
            disabled={acts.busy}
            onClick={() => acts.press(act, 'show')}
            size="sm"
            type="button"
            variant="quiet"
          >
            Show the button now
          </Button>
        ) : null}
      </div>
    );
  return (
    <p className="fy-act__line" data-act-ended={act.ended?.said ?? ''} role="status">
      {act.ended?.said === 'yes' ? '✓ ' : ''}
      {actEnd(act)}
    </p>
  );
}

/**
 * What the program says to look at before this yes, and what the yes brings: over the document, as on the question's own page. The yes waits until it stands
 * there, for it may name what the spec itself does not say.
 */
export function ActNote({
  runtime,
  act,
  acts,
}: {
  readonly runtime: AgendaRuntime;
  readonly act: ItemAct;
  readonly acts: Pick<ActsOnPage, 'onNote'>;
}) {
  const read = useAgendaRound(runtime, act.id, true, String(act.asked));
  const { onNote } = acts;
  const here = read.kind === 'ready' && read.round.id === act.id;
  useEffect(() => {
    if (here) onNote(act);
  }, [here, act, onNote]);
  if (read.kind === 'failed')
    return (
      <p className="fy-act__line" data-act-note-failed="" role="alert">
        Couldn’t read what to look at before the yes.{' '}
        <Button onClick={read.retry} size="sm" type="button" variant="quiet">
          Try again
        </Button>
      </p>
    );
  if (!here) return null;
  const { agenda } = read.round;
  const after = agenda.rounds.at(-1)?.after;
  return (
    <div className="fy-act" data-act-note={act.thing}>
      {agenda.whereWeAre === undefined ? null : (
        // The program's words over the yes to a document: no second thing to press stands in them, whosever item this is.
        <MergeCardsHere when={false}>
          <AskSection
            docKey={`agenda:${act.id}:where`}
            label="Before you say yes"
            ownName
            part="where"
            text={agenda.whereWeAre}
            whole
          />
        </MergeCardsHere>
      )}
      {after === undefined ? null : <p className="fy-act__line">{after}</p>}
    </div>
  );
}

/** What the yes is called: while it is off for a text that was not read yet, it says what to read. */
const yesWords = (act: ItemAct, stands: ActState['stands'], words: string): string =>
  stands === 'end' ? 'Read to the end first' : stands === 'newer' ? `Read version ${String(act.version)} first` : words;

/**
 * The words the yes is about: the text of the document the Board draws before this mark, not its whole view. A design has the list of its pages beside the text,
 * and that list scrolls by itself: a name cut off in it is no last line. What stands before the mark, where no document is drawn.
 */
const wordsBefore = (mark: Element): Element => {
  const view = mark.previousElementSibling;
  return view?.querySelector('.fy-work-doc__text')?.firstElementChild ?? view ?? mark;
};

/**
 * The end of the document of an act: its yes waits until this came into sight. It stands right under the last line, over the foot of the tab. A text that
 * waits for a yes begins at its TOP, also when a new version takes the place of the one he was at the end of: else its end would be in sight unread.
 * Where the text has a drawing the end counts once it stayed for a moment and nothing above it is on its way: a diagram that comes late pushes it down.
 */
export function ActTextEnd({
  act,
  acts,
}: {
  readonly act: ItemAct;
  readonly acts: Pick<ActsOnPage, 'onEnd' | 'stateOf'>;
}) {
  const { onEnd } = acts;
  const waits = act.state === 'open' && acts.stateOf(act).stands === 'end';
  const mark = useRef<HTMLDivElement>(null);
  /** The text that was brought to its top: once for each, a mere re-read of the item moves nothing. */
  const begun = useRef<string | undefined>(undefined);
  const now = useRef(act);
  now.current = act;
  const text = `${act.id}.v${String(act.asked)}`;
  useLayoutEffect(() => {
    const node = mark.current;
    if (!waits || node === null) return undefined;
    const sheet = node.closest('.fy-ask-sheet');
    if (begun.current !== text && sheet !== null) sheet.scrollTop = 0;
    begun.current = text;
    // The foot of this very tab, right after the mark, stays over the last lines while they scroll: under it nothing is in sight.
    const next = node.nextElementSibling;
    const foot = next instanceof HTMLElement && next.matches('.fy-item__foot') ? next.offsetHeight : 0;
    /** The tab: the document and this mark. */
    const tab = node.parentElement;
    let drop = (): void => undefined;
    /**
     * The words whose last line was in sight, and how tall they were. The mark stands under the whole view, and beside a short page the list of pages makes that tall:
     * the line and the mark are never on the screen together then, so the line counts from any one look. Words that grew, or others, begin anew.
     */
    let had: { readonly words: Element; readonly height: number } | undefined;
    const hadLine = (): boolean => {
      const words = wordsBefore(node);
      const { height } = words.getBoundingClientRect();
      if (had?.words !== words || height > had.height + 1) had = undefined;
      if (had === undefined && lastLineInSight(words)) had = { words, height };
      return had !== undefined;
    };
    const looks = setInterval(hadLine, END_STAYS_MS / END_LOOKS);
    /** The mark is in sight; the last line may not have been yet, then it is asked until it was. */
    const read = (): void => {
      if (hadLine()) {
        onEnd(now.current);
        return;
      }
      const timer = setTimeout(read, END_STAYS_MS / END_LOOKS);
      drop = () => clearTimeout(timer);
    };
    const sight = new IntersectionObserver(
      seen => {
        drop();
        if (seen.at(-1)?.isIntersecting !== true) return;
        if (tab === null || !holdsDrawing(tab)) read();
        else
          drop = whenEndStands(tab, node, () => {
            // Not when it was pushed out of the sheet in this very moment: the observer says so next.
            if (node.getBoundingClientRect().top <= (sheet?.getBoundingClientRect().bottom ?? window.innerHeight))
              read();
          });
      },
      { root: sheet, rootMargin: `0px 0px -${String(Math.max(0, foot - 8))}px 0px` },
    );
    sight.observe(node);
    return () => {
      clearInterval(looks);
      drop();
      sight.disconnect();
    };
  }, [waits, text, onEnd]);
  return waits ? <div aria-hidden="true" className="fy-act__end" data-act-end={act.thing} ref={mark} /> : null;
}

/** The foot of the tab of one act, where an item has several. */
export function ActFoot({ act, acts }: { readonly act: ItemAct; readonly acts: ActsOnPage }) {
  const { pressing, ready, stands } = acts.stateOf(act);
  return (
    <div className="fy-item__foot fy-act" data-act={act.thing} data-act-state={act.state}>
      <ActLine act={act} acts={acts} />
      {act.state === 'open' && !acts.may ? null : act.state === 'open' ? (
        <div className="fy-act__buttons">
          <Button
            busy={pressing === 'approve'}
            data-act-yes=""
            disabled={!ready || acts.busy}
            onClick={() => acts.press(act, 'approve')}
            type="button"
            variant="primary"
          >
            {yesWords(act, stands, `Approve this ${actNoun(act)}`)}
          </Button>
          <Button
            busy={pressing === 'not-now'}
            data-act-no=""
            disabled={acts.busy}
            onClick={() => acts.press(act, 'not-now')}
            type="button"
            variant="secondary"
          >
            Not now
          </Button>
        </div>
      ) : (
        <ActRestsOrEnded act={act} acts={acts} />
      )}
    </div>
  );
}

/** Hands what the Board's view shows to the page: the bottom button must know it, whichever tab stands open. */
export function ActSeen({
  act,
  acts,
  seen,
}: {
  readonly act: ItemAct;
  readonly acts: Pick<ActsOnPage, 'onSeen'>;
  readonly seen: SpecSeen | null;
}) {
  const { onSeen } = acts;
  useEffect(() => onSeen(act, seen), [act, seen, onSeen]);
  return null;
}

/** "To do": one line for each act, ticked by the machine alone, also when it was settled elsewhere. A press on a line opens its tab. */
export function ActsTodo({ acts, onOpen }: { readonly acts: ActsOnPage; readonly onOpen: OpenAct }) {
  return (
    <section aria-label="To do" className="fy-act__todo" data-acts-todo="">
      <ul className="fy-item__stepList">
        {acts.each.map(act => {
          const end = actEnd(act);
          const yes = act.ended?.said === 'yes';
          return (
            <li
              className="fy-act__row"
              data-act-row={act.thing}
              data-done={end === undefined ? undefined : ''}
              key={act.thing}
            >
              <span aria-hidden="true" className="fy-act__tick" data-on={yes ? '' : undefined}>
                {yes ? '✓' : ''}
              </span>
              <button className="fy-act__open" onClick={() => onOpen(act)} type="button">
                <span className="fy-act__name">{actName(act)}</span>
                <span className="fy-act__state">
                  {end ?? (act.state === 'resting' ? 'Your ferret reads your words first' : 'Read and approve')}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="fy-act__line">It ticks itself.</p>
    </section>
  );
}

/** How many still wait, for the tab's name. */
export const actsLeft = (acts: Pick<ActsOnPage, 'each'>): number =>
  acts.each.filter(act => act.state !== 'ended').length;

/** The bottom buttons of an item with ONE act that waits; `undefined`: the item has none there. */
export function bottomAct(
  acts: ActsOnPage,
  onOpen: OpenAct,
  /** Whether its document stands open: then no button leads there. */
  isOpen: (act: ItemAct) => boolean,
): { readonly choices: readonly AskChoice[]; readonly pressed: string | null; readonly line: ReactNode } | undefined {
  const [act] = acts.each;
  if (act === undefined || acts.several) return undefined;
  const { stands, pressing, ready } = acts.stateOf(act);
  const line = (
    <>
      <ActLine act={act} acts={acts} />
      {act.state === 'open' ? null : <ActRestsOrEnded act={act} acts={acts} />}
    </>
  );
  if (act.state !== 'open') return { choices: [], pressed: null, line };
  const later: AskChoice = { key: 'act:no', label: 'Not now', tone: 'calm', onPress: () => acts.press(act, 'not-now') };
  const read: AskChoice = { key: 'act:read', label: `Read the ${actNoun(act)}`, onPress: () => onOpen(act) };
  const yesHere = stands === 'press' || stands === 'no' || stands === 'end' || (stands !== 'read' && isOpen(act));
  if (!acts.may) return { choices: yesHere ? [] : [read], pressed: null, line };
  return {
    line,
    pressed: pressing === undefined ? null : pressing === 'not-now' ? 'act:no' : 'act:yes',
    choices: [
      yesHere
        ? {
            key: 'act:yes',
            label: yesWords(act, stands, `Approve the ${actNoun(act)}`),
            held: !ready,
            onPress: () => acts.press(act, 'approve'),
          }
        : read,
      later,
    ],
  };
}
