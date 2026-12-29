import type { MarkdownDiffProps } from '@ferretry/app';
import { diffDocuments } from 'durian-markdown/diff';
import { renderDiff } from 'durian-markdown/diff/view';
import 'durian-markdown/diff-styles.css';
import { useId, useMemo } from 'react';
import { diffOptions, namesOf, overCharacters, viewOptions } from './md-diff-options.ts';
import { unseenLines, unseenSentence } from './md-diff-unseen.ts';

/**
 * DURIAN'S OWN DIFF VIEWER (`durian-markdown/diff`), for the changed Markdown / Durian Markdown file of a pull request and of a
 * ferret's change. Provided to the shell (`ShellProvides.markdownDiff`) and loaded at the press of Rendered, with its own
 * stylesheet (scoped under `.fy-dh12`, `packages/app/scripts/vite-durian-diff.ts`), so it never reaches a chat message.
 *
 * What it draws is a REACT TREE (`renderDiff`), never an HTML string: nothing is set as markup. What it may ask and run is
 * said in `md-diff-options.ts`.
 *
 * TWO THINGS IT SAYS INSTEAD OF DRAWING WRONG. OVER ITS LIMIT (the package's untrusted caps: too many blocks, too many changed lines) the
 * package would draw only its own line diff, so the caller's own view stands, with the reason. And a change the picture does not show
 * (an address behind the same words, a comment, a link definition, white space) is said in one line above it, with where it is
 * (`md-diff-unseen.ts`).
 */
export default function MarkdownDiff(props: MarkdownDiffProps) {
  const { oldText, newText, trust, mode, fallback } = props;
  // Each view has its own names: two changed files on one page must share no id.
  const names = namesOf(useId());
  const long = overCharacters(oldText, newText);
  // Over the characters limit the package is not called: a long line held the whole page still while it was drawn.
  const model = useMemo(
    () => (long === undefined ? diffDocuments(oldText ?? '', newText ?? '', diffOptions(names)) : undefined),
    [oldText, newText, names, long],
  );
  const capped = long ?? model?.capped ?? model?.raw.capped;
  const unseen = useMemo(
    () => (model !== undefined && capped === undefined ? unseenLines(model) : []),
    [model, capped],
  );
  const drawn = useMemo(
    () => (model !== undefined && capped === undefined ? renderDiff(model, viewOptions({ trust, mode }, names)) : null),
    [model, capped, trust, mode, names],
  );
  if (capped !== undefined)
    return (
      <div data-md-diff-capped="">
        <p className="m-0 px-3 py-1 text-meta text-muted" role="status">
          This file is too large to compare here ({capped}). Open Code to see what changed.
        </p>
        {fallback}
      </div>
    );
  return (
    // `mode` is read once by the package's view: a new mode is a new view.
    <div className="fy-dh12 min-w-0 overflow-x-auto [&_.dh-ctl_.dh-seg]:hidden" data-md-diff={trust} key={mode}>
      {unseen.length > 0 && (
        <p className="m-0 px-3 py-1 text-meta text-warn" data-md-diff-unseen="" role="status">
          {unseenSentence(unseen)}
        </p>
      )}
      {drawn}
    </div>
  );
}
