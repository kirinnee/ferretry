/**
 * A task's text as the task detail draws it. There is no renderer of the Board's own: the text goes through the one Work
 * prose view (`WorkProse`), so a task's brief, spec, clarifications and progress are drawn by the same Durian hypermedia
 * as the chat and the agenda — Markdown, tables, `terminal` parts, the same proof before a `&F12` link. A reference links
 * only where `TaskReferences` (`task-references.tsx`) proved it.
 */

import { AddressesStay, type ProseTerm, ShownWhole, WorkProse } from '@ferretry/app';
import { everySignSeen } from '@ferretry/std';
import { type ReactNode, useMemo } from 'react';
import { letterForLetter } from '../../contract/index.ts';

/** A function that draws a text: what a section takes so a host can draw it another way. */
export type ProseRenderer = (text: string) => ReactNode;

/** The text, drawn by the one Work prose view. */
export const taskProse: ProseRenderer = text => <WorkProse className="fy-seg" text={text} />;

/**
 * The task's text drawn WITH ITS GLOSSARY: each use of one of the task's terms in the prose is a term the reader can ask
 * about. The terms go to the one Work prose view, which hands them to Durian as a host inline: nothing is marked in the page
 * afterwards. A task with no terms draws as `taskProse` does.
 */
export const termedProse =
  (terms: readonly ProseTerm[]): ProseRenderer =>
  text => <WorkProse className="fy-seg" terms={terms} text={text} />;

/**
 * A TEXT THAT IS APPROVED, the one way the board draws it: whole, letter for letter (`letterForLetter`), with the task's glossary. What must hold for every
 * text with a yes beside it is said here and nowhere else.
 *
 * It is looked at once it stands there (`ShownWhole`), and `onShown` is told: a yes waits for that. A host that draws the text in `parts` gets them
 * drawn, for a place of its own each (`children`); the look is always for the whole text.
 */
export function ApprovedProse({
  text,
  terms,
  docKey,
  parts,
  onShown,
  children,
}: {
  readonly text: string;
  readonly terms: readonly ProseTerm[];
  readonly docKey?: string;
  readonly parts?: readonly string[];
  readonly onShown?: (whole: boolean) => void;
  readonly children?: (drawn: readonly ReactNode[]) => ReactNode;
}): ReactNode {
  const written = useMemo(() => letterForLetter(text), [text]);
  const pieces = useMemo(() => parts?.map(part => letterForLetter(part)) ?? [written], [parts, written]);
  const drawn = pieces.map((piece, at) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a part is its place in the text
    <WorkProse className="fy-seg" key={at} terms={terms} text={piece} {...(docKey === undefined ? {} : { docKey })} />
  ));
  return (
    <AddressesStay>
      <ShownWhole onShown={onShown} plain={everySignSeen(text)} written={written}>
        {children === undefined ? drawn : children(drawn)}
      </ShownWhole>
    </AddressesStay>
  );
}

/** Text in point form: the Work prose view in a box that may shrink and wrap. */
export function PointForm({
  text,
  className = '',
  renderProse = taskProse,
}: {
  readonly text: string;
  readonly className?: string;
  readonly renderProse?: ProseRenderer;
}) {
  return <div className={`${className} min-w-0 break-words`.trim()}>{renderProse(text)}</div>;
}
