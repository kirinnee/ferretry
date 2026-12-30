/**
 * ONE PART OF AN OPEN ASK: its label (said to a screen reader alone where the place says it) and its words. A part may show only its first lines, with "More" under them, or start closed (a long background, the ferret's further tabs): the question stays near.
 * An agenda is a smaller view of a conversation: there is no text field here, only the way to the one below.
 *
 * FOUR PARTS ARE SEGMENTS (`ui/segments.tsx`: one table for the name, the sign and the colour role): what you wanted (`about`), what this is based on
 * (`basis`), what is around it (`around`, and the context of an older item, `background`) and where we are (`where`). A segment shows its NAME and its SIGN,
 * never the colour alone, the same in every item, and is not drawn at all when it has no words. A part that ALLOWS something with a press is never folded.
 */

import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { isLong } from '../../lib/ask-view.ts';
import { useMergeCardsHere } from './merge-cards-here.tsx';
import { SegmentSign, segmentOfPart, WorkProse } from '../../shell.ts';
import './ask-wide-sizes.css';

/** "You asked:" and "Not asked by you:" begin what an older item wrote into `about`: the segment says it by its name, so those words are not drawn. */
const ASKED = /^\s*(?:you asked|not asked by you)\s*:\s*/iu;
const NOT_ASKED = /^\s*not asked by you\s*:/iu;

export interface AskSectionProps {
  /** Names the part (`about`, `basis`, `around`, `background`, `where`): a test and the stylesheet read it. */
  readonly part: string;
  /** The part's name for a part that is no segment (and for a segment whose `ownName` is set). A segment is named by its table. */
  readonly label: string;
  readonly text: string;
  readonly docKey: string;
  /** Closed until it is opened: only its label shows. */
  readonly shut?: boolean;
  /** Only the first lines of a long text, and "More" under them: what stands below must stay in the first screen. */
  readonly brief?: boolean;
  /** Plugins that asked to change how this kind of text is drawn may (a notice's words only). */
  readonly postProcessing?: 'agenda-text' | undefined;
  /** The ferret did this on its own: the first segment is then called "The ferret's own idea", not "What you wanted". */
  readonly idea?: boolean | undefined;
  /** A press under this part ALLOWS something: it is never folded or cut, he reads all of it first. */
  readonly allows?: boolean | undefined;
  /** The part keeps its own `label` as its name (the card of a task's result, "What Nova says"), not its segment's. */
  readonly ownName?: boolean | undefined;
  /** A PROGRAM asks (a permission, a merge or push question, a sign-in, a Request, a program's own item): the about card is "What this is about", never "What you wanted", and its words stand as written. */
  readonly program?: boolean | undefined;
  /** What stands at the END of the card, under its words (a notice's Got it): inside the card, never above the words. */
  readonly children?: ReactNode;
  /** Never folded, whatever its length: what a task's result says (a warning is read before the press). */
  readonly whole?: boolean;
}
// Every part that is one of the cards (what I need, about, based on, context, where we are) is drawn as a named card in every item, old form or new: no item is
// "plain" any more (Kirin, Dec 26 10:06 PM: "where are all the agenda fields?"). A part that is no card (links, a tab's words) keeps its label.

export function AskSection({
  part,
  label,
  text,
  docKey,
  shut: shutAsked = false,
  brief: briefAsked = false,
  postProcessing,
  idea = false,
  allows = false,
  whole: wholeAlways = false,
  ownName = false,
  program = false,
  children,
}: AskSectionProps) {
  const segment = segmentOfPart(part);
  const wanted = part === 'about' && segment !== undefined && !program;
  const ownIdea = wanted && (idea || NOT_ASKED.test(text));
  const words = wanted ? text.replace(ASKED, '') : text;
  const cards = useMergeCardsHere();
  /** A card is never behind "More", nor half of one before it. */
  const holdsCard = cards.mergeCards === true && text.includes('%merge:');
  const shut = allows ? false : shutAsked;
  // THE TOP CARDS STAND WHOLE UP TO TEN LINES: a part with a name shows all its words; only a wall of text over ten lines folds, and "More" opens it.
  // A part that ALLOWS something is never folded.
  // Only words that can run past the lines (about 110 characters, or a break) are folded: a short card never has a More.
  const top =
    segment !== undefined &&
    part !== 'links' &&
    !allows &&
    !wholeAlways &&
    !holdsCard &&
    (text.length > 110 || text.includes('\n'));
  // A quote at the start ("> Which bus?" then the answer) never counts as the part shown: the quote AND the first lines after it are seen before More.
  const quoted = top && /^\s*>/u.test(text);
  const brief = allows || holdsCard ? false : top || briefAsked;
  const name =
    segment === undefined || ownName
      ? label
      : program && segment.otherName !== undefined
        ? segment.otherName
        : ownIdea && segment.ownIdeaName !== undefined
          ? segment.ownIdeaName
          : segment.name;
  const body = useId();
  const [open, setOpen] = useState(!shut);
  const [whole, setWhole] = useState(false);
  const cut = brief && (top || isLong(words)) && !whole;
  const box = useRef<HTMLDivElement>(null);
  // On a wide page a "long" text may stand in the room it has: then there is nothing more to show.
  const [fits, setFits] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: other words, or the words shown whole, are measured again
  useLayoutEffect(() => {
    const element = box.current;
    if (!cut || element === null) return;
    const measure = (): void => setFits(element.clientHeight > 0 && element.scrollHeight <= element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild !== null) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, [cut, words]);
  // A segment with no words is not drawn: no name, no gap.
  if (segment !== undefined && words.trim() === '') return null;
  const head = (
    <div className="fy-ask-part__head">
      <h2 className="fy-ask-part__label">
        {segment !== undefined ? (
          <span aria-hidden="true" className="fy-ask-part__sign" data-seg-sign={segment.id}>
            <SegmentSign segment={segment} />
          </span>
        ) : null}
        {shut ? (
          <button
            aria-controls={body}
            aria-expanded={open}
            className="fy-ask-part__toggle"
            onClick={() => setOpen(!open)}
            type="button"
          >
            {name}
          </button>
        ) : (
          name
        )}
      </h2>
    </div>
  );
  const prose = (
    <WorkProse docKey={docKey} text={words} {...cards} {...(postProcessing === undefined ? {} : { postProcessing })} />
  );
  const more =
    open && brief && (top || isLong(words)) && !(cut && fits) ? (
      <button
        aria-controls={body}
        aria-expanded={whole}
        className="fy-ask-part__more"
        data-ask-more-words=""
        onClick={() => setWhole(!whole)}
        type="button"
      >
        {whole ? 'Less' : 'More'}
      </button>
    ) : null;
  // A segment's name is the FIRST FLOATING PIECE INSIDE the box that may be cut, so the words flow under it and a cut never leaves a narrow column beside it.
  const inside = segment !== undefined;
  return (
    <section
      aria-label={name}
      className="fy-ask-part"
      data-ask-part={part}
      data-program={program ? '' : undefined}
      {...(segment === undefined ? {} : { 'data-seg': segment.id })}
    >
      {inside ? (
        <div className="fy-ask-part__box">
          {open ? (
            <div
              className="fy-ask-part__text"
              data-brief={cut ? (fits ? 'fits' : 'cut') : undefined}
              data-quoted={quoted ? '' : undefined}
              data-top={top ? '' : undefined}
              id={body}
              ref={box}
            >
              {head}
              <div className="fy-ask-part__prose">{prose}</div>
            </div>
          ) : (
            head
          )}
          {more}
          {children}
        </div>
      ) : (
        <>
          {head}
          {open ? (
            <div
              className="fy-ask-part__text"
              data-brief={cut ? (fits ? 'fits' : 'cut') : undefined}
              data-quoted={quoted ? '' : undefined}
              data-top={top ? '' : undefined}
              id={body}
              ref={box}
            >
              {prose}
            </div>
          ) : null}
          {more}
          {children}
        </>
      )}
    </section>
  );
}
