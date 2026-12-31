/**
 * WHAT STANDS BESIDE THE YES ON A DESIGN: how many of its pages were read, and which were not, each a press away; or the pages that could not be
 * read, which hold the yes. A page nobody opened never holds it: it is said, by name, and that is all.
 */
import { plainWords } from '@ferretry/std';
import { type ReactNode, useEffect, useId, useState } from 'react';

export interface NamedPage {
  readonly id: string;
  readonly title: string;
}

const namesOf = (pages: readonly NamedPage[]): string => pages.map(page => `“${page.title}”`).join(', ');

export function ReadCount({
  total,
  unread,
  onOpen,
}: {
  readonly total: number;
  /** The pages not read yet, in the order of reading. */
  readonly unread: readonly NamedPage[];
  readonly onOpen: (page: string) => void;
}): ReactNode {
  const [listed, setListed] = useState(false);
  const list = useId();
  if (unread.length === 0)
    return (
      <p className="fy-board-detail__quiet" data-read-count={total}>
        You have read all {total} pages.
      </p>
    );
  const read = total - unread.length;
  return (
    <div className="fy-read-count">
      <button
        aria-controls={listed ? list : undefined}
        aria-expanded={listed}
        className="fy-read-count__line"
        data-read-count={read}
        onClick={() => setListed(!listed)}
        type="button"
      >
        You have read {read} of {total} pages.
      </button>
      {listed ? (
        <div className="fy-read-count__list" id={list}>
          <span>Not read yet:</span>
          {unread.map(page => (
            <button
              className="fy-read-count__page"
              data-unread={page.id}
              key={page.id}
              onClick={() => {
                setListed(false);
                onOpen(page.id);
              }}
              type="button"
            >
              {plainWords(page.title)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** How long pages may be on their way before a held yes says so. */
export const COMING_MS = 1_500;

/** Pages are still on their way, and the yes waits for them: said only when it takes longer than a moment. */
export function PagesComing({
  here = false,
}: {
  /** Every page is here; what is still on its way belongs to the one on the screen. */
  readonly here?: boolean;
}): ReactNode {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), COMING_MS);
    return () => clearTimeout(timer);
  }, []);
  return late ? (
    <p className="fy-board-detail__quiet" data-pages-coming="" role="status">
      {here
        ? 'This page is still loading. You can approve once it is here.'
        : 'Some pages are still loading. You can approve once they are here.'}
    </p>
  ) : null;
}

/** The pages, or the pictures of the open one, that nobody can see now. They hold the yes. */
export function PagesMissing({
  pages,
  what = 'page',
  onRetry,
}: {
  readonly pages: readonly NamedPage[];
  readonly what?: 'page' | 'picture';
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <p className="fy-board-detail__quiet" data-approve-held="" role="status">
      The {what}
      {pages.length === 1 ? '' : 's'} {namesOf(pages)} could not be read, so you cannot approve yet.{' '}
      <button className="kt-btn" onClick={onRetry} type="button">
        Try again
      </button>
    </p>
  );
}

/** Pictures of the open page that no app can draw. They hold the yes, and asking again changes nothing: only their ferret can mend them. */
export function PicturesBroken({ paths }: { readonly paths: readonly string[] }): ReactNode {
  const one = paths.length === 1;
  return (
    <p className="fy-board-detail__quiet" data-approve-held="" role="status">
      The picture{one ? '' : 's'} {namesOf(paths.map(path => ({ id: path, title: path })))} cannot be drawn, so you
      cannot approve yet. Its ferret has to hand the design over again with {one ? 'a good one' : 'good ones'}.
    </p>
  );
}
