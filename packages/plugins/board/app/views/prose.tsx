/**
 * A task's text as the task detail draws it. There is no renderer of the Board's own: the text goes through the one Work
 * prose view (`WorkProse`), so a task's brief, spec, clarifications and progress are drawn by the same Durian hypermedia
 * as the chat and the agenda — Markdown, tables, `terminal` parts, the same proof before a `&F12` link. A reference links
 * only where `TaskReferences` (`task-references.tsx`) proved it.
 */

import { type ProseTerm, WorkProse } from '@ferretry/app';
import type { ReactNode } from 'react';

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
