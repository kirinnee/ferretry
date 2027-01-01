/**
 * A task's text as the task detail draws it. There is no renderer of the Board's own: the text goes through the one Work
 * prose view (`WorkProse`), so a task's brief, spec, clarifications and progress are drawn by the same Durian hypermedia
 * as the chat and the agenda — Markdown, tables, `terminal` parts, a page's own diagrams and charts, the same proof before a `&F12` link. A reference links
 * only where `TaskReferences` (`task-references.tsx`) proved it.
 */

import { AddressesStay, type ProseTerm, type WhoseWords, WorkProse } from '@ferretry/app';
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { letterForLetter, pageParts } from '../../contract/index.ts';
import { marked, PageBody } from './detail/page-body.tsx';
import { WholeText } from './whole-text.tsx';

/** A function that draws a text: what a section takes so a host can draw it another way. Whoever calls it says whose words they are; `undefined`: nobody knows. */
export type ProseRenderer = (text: string, by: WhoseWords | undefined) => ReactNode;

/** The text, drawn by the one Work prose view. */
export const taskProse: ProseRenderer = (text, by) => <WorkProse by={by} className="fy-seg" text={text} />;

/**
 * The task's text drawn WITH ITS GLOSSARY: each use of one of the task's terms in the prose is a term the reader can ask
 * about. The terms go to the one Work prose view, which hands them to Durian as a host inline: nothing is marked in the page
 * afterwards. A task with no terms draws as `taskProse` does.
 */
export const termedProse =
  (terms: readonly ProseTerm[]): ProseRenderer =>
  (text, by) => <WorkProse by={by} className="fy-seg" terms={terms} text={text} />;

const letters = (text: string): string => text.replace(/\s+/gu, '');

/** The parts of a text that holds a drawing or a picture; undefined: it holds none, or the parts are not all of it, and it is drawn and looked at as one. */
const pagesOf = (text: string, parts: readonly string[]): readonly string[] | undefined =>
  parts.some(part => pageParts(part, {}, undefined).some(({ kind }) => kind !== 'text')) &&
  letters(parts.join('')) === letters(text)
    ? parts
    : undefined;

const NOTHING_LIVE = {};

function InPages({
  pages,
  terms,
  docKey,
  waits,
  onShown,
  children,
}: {
  readonly pages: readonly string[];
  readonly terms: readonly ProseTerm[];
  readonly docKey: string;
  readonly waits: boolean;
  readonly onShown: ((whole: boolean) => void) | undefined;
  readonly children: ((drawn: readonly ReactNode[]) => ReactNode) | undefined;
}): ReactNode {
  const [standing, setStanding] = useState<ReadonlySet<number>>(new Set());
  const whole = pages.every((_, at) => standing.has(at));
  const told = useRef(onShown);
  told.current = onShown;
  // Before the page is painted: a text that just came is never taken for the one that stood there.
  useLayoutEffect(() => {
    told.current?.(whole);
  }, [whole]);
  const drawn = pages.map((page, at) => (
    <PageBody
      docKey={`${docKey}:${String(at)}`}
      // biome-ignore lint/suspicious/noArrayIndexKey: a part is its place in the text
      key={at}
      live={NOTHING_LIVE}
      markdown={page}
      onStands={now => setStanding(marked(at, now.whole))}
      pictures={undefined}
      terms={terms}
      waits={waits}
    />
  ));
  return children === undefined ? drawn : children(drawn);
}

/**
 * A TEXT THAT IS APPROVED, the one way the board draws it: whole, letter for letter (`letterForLetter`), with the task's glossary. What must hold for every
 * text with a yes beside it is said here and nowhere else.
 *
 * It is looked at once it stands there (`ShownWhole`), and `onShown` is told: a yes waits for that. A host that draws the text in `parts` gets them
 * drawn, for a place of its own each (`children`); the look is always for the whole text.
 *
 * A text with a drawing or a picture in it (`contract/work/page-parts.ts`) is drawn as a page of a design is (`PageBody`): the drawing, and its source behind a button under
 * it. Then each of its parts is looked at, and all of them are the text.
 */
export function ApprovedProse({
  text,
  terms,
  docKey,
  parts,
  waits = true,
  onShown,
  children,
}: {
  readonly text: string;
  readonly terms: readonly ProseTerm[];
  readonly docKey?: string;
  readonly parts?: readonly string[];
  /** The text waits for somebody's yes. */
  readonly waits?: boolean;
  readonly onShown?: (whole: boolean) => void;
  readonly children?: (drawn: readonly ReactNode[]) => ReactNode;
}): ReactNode {
  const written = useMemo(() => letterForLetter(text, { beside: true }), [text]);
  const pieces = useMemo(
    () => parts?.map(part => letterForLetter(part, { beside: true })) ?? [written],
    [parts, written],
  );
  const pages = useMemo(() => pagesOf(text, parts ?? [text]), [text, parts]);
  if (pages !== undefined)
    return (
      <AddressesStay>
        <InPages docKey={docKey ?? 'approved'} key={docKey} onShown={onShown} pages={pages} terms={terms} waits={waits}>
          {children}
        </InPages>
      </AddressesStay>
    );
  const drawn = pieces.map((piece, at) => (
    <WorkProse
      by="ferret"
      className="fy-seg"
      // biome-ignore lint/suspicious/noArrayIndexKey: a part is its place in the text
      key={at}
      terms={terms}
      text={piece}
      {...(docKey === undefined ? {} : { docKey })}
    />
  ));
  return (
    <AddressesStay>
      <WholeText docKey={docKey ?? 'approved'} onShown={onShown} plain={text} terms={terms} written={written}>
        {children === undefined ? drawn : children(drawn)}
      </WholeText>
    </AddressesStay>
  );
}

/** Text in point form: the Work prose view in a box that may shrink and wrap. */
export function PointForm({
  text,
  by,
  className = '',
  renderProse = taskProse,
}: {
  readonly text: string;
  readonly by: WhoseWords | undefined;
  readonly className?: string;
  readonly renderProse?: ProseRenderer;
}) {
  return <div className={`${className} min-w-0 break-words`.trim()}>{renderProse(text, by)}</div>;
}
