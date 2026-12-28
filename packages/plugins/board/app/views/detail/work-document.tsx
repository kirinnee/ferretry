/**
 * ONE DOCUMENT OF THE WORK, DRAWN WHOLE: a spec, plans, what discovery found, a result. It is the one view for all of them, on a task's page
 * and inside an item of the Agenda, so a document looks and reads the same wherever it stands.
 *
 * It decides nothing and reads nothing: the text, the version and where it stands come from outside, and so do its buttons (`actions`: beside
 * the version where the view is wide, at the foot where it is narrow). A document of several pages gets a list of them, a column at the left or
 * one row that opens; one of a single page is just its text. Wide and narrow are the VIEW's own width, never the screen's. The root says which task, page and version
 * is drawn (`data-doc-*`), so words taken from it can say where they stand.
 */
import type { ProseTerm } from '@ferretry/app';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, type Ref, useState } from 'react';
import { formatTaskRef } from '../../../contract/index.ts';
import { Prose } from './board-detail-sections.tsx';

export interface WorkDocumentPage {
  readonly id: string;
  readonly title: string;
  /** Pages with the same group stand together under its name in the list. */
  readonly group?: string;
  /** Said beside the page's name in the list. */
  readonly mark?: 'new' | 'changed';
  /** The page's text; absent while it is still being read. */
  readonly markdown?: string;
  /** Drawn in place of the plain text, by a host that marks something in it (what changed since the last version read). */
  readonly body?: ReactNode;
}

export interface WorkDocumentProps {
  readonly task: string;
  /** `null` for a document that has no versions (a result). */
  readonly version: number | null;
  /** Where its yes stands; `null` when it needs none or nothing is said about it. */
  readonly state: 'draft' | 'waits' | 'approved' | null;
  /** The words after the version ("waiting for your yes"); absent: the version and the task alone. */
  readonly stateText?: string | undefined;
  readonly pages: readonly WorkDocumentPage[];
  /** The page on show; absent: the first. */
  readonly page?: string;
  readonly onPage?: (id: string) => void;
  readonly terms?: readonly ProseTerm[];
  /** The host's own buttons. */
  readonly actions?: ReactNode;
  /** The version line, for a host that moves the focus to it. */
  readonly headRef?: Ref<HTMLParagraphElement>;
  /** Drawn between the head and the text. */
  readonly note?: ReactNode;
  /** Drawn after the text. */
  readonly children?: ReactNode;
}

const TONE = { draft: undefined, waits: 'accent', approved: 'ok' } as const;

export function WorkDocument({
  task,
  version,
  state,
  stateText,
  pages,
  page,
  onPage,
  terms,
  actions,
  headRef,
  note,
  children,
}: WorkDocumentProps): ReactNode {
  const shown = pages.find(each => each.id === page) ?? pages[0];
  const [listed, setListed] = useState(false);
  const groups = [...new Set(pages.map(each => each.group))];
  return (
    <div
      className="fy-work-doc"
      data-doc-page={shown?.id}
      data-doc-task={task}
      data-doc-version={version ?? undefined}
      data-pages={pages.length > 1 ? '' : undefined}
    >
      <div className="fy-work-doc__grid">
        {version === null ? null : (
          <p className="fy-work-state fy-work-doc__head" data-state={state ?? 'none'} ref={headRef} tabIndex={-1}>
            <span className="kt-badge" data-tone={state === null ? undefined : TONE[state]}>
              version {version}
            </span>{' '}
            of {formatTaskRef({ id: task })}
            {stateText === undefined ? '' : `: ${stateText}`}
          </p>
        )}
        {note === undefined || note === null ? null : <div className="fy-work-doc__note">{note}</div>}
        {pages.length < 2 ? null : (
          <nav aria-label="Pages" className="fy-work-doc__pages" data-open={listed ? '' : undefined}>
            <button
              aria-expanded={listed}
              className="fy-work-doc__here"
              onClick={() => setListed(!listed)}
              type="button"
            >
              {shown?.title}
              <ChevronDown aria-hidden="true" size={14} />
            </button>
            <div className="fy-work-doc__list">
              {groups.map(group => (
                <div className="fy-work-doc__group" key={group ?? ''}>
                  {group === undefined ? null : <span className="fy-work-doc__group-name">{group}</span>}
                  {pages
                    .filter(each => each.group === group)
                    .map(each => (
                      <button
                        aria-current={each.id === shown?.id ? 'page' : undefined}
                        className="fy-work-doc__page"
                        key={each.id}
                        onClick={() => {
                          setListed(false);
                          onPage?.(each.id);
                        }}
                        type="button"
                      >
                        {each.title}
                        {each.mark === undefined ? null : <span className="fy-work-doc__mark">{each.mark}</span>}
                      </button>
                    ))}
                </div>
              ))}
            </div>
          </nav>
        )}
        <div className="fy-work-doc__text">
          {shown === undefined
            ? null
            : (shown.body ??
              (shown.markdown === undefined ? (
                <p className="fy-board-detail__quiet" role="status">
                  Reading {shown.title}…
                </p>
              ) : (
                <Prose
                  docKey={`task:${task}:${shown.id}:${String(version ?? 0)}`}
                  text={shown.markdown}
                  {...(terms === undefined ? {} : { terms })}
                />
              )))}
          {children}
        </div>
        {actions === undefined ? null : <div className="fy-work-doc__actions">{actions}</div>}
      </div>
    </div>
  );
}
