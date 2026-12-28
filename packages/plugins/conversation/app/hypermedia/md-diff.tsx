import type { MarkdownDiffProps } from '@ferretry/app';
import { diffDocuments } from 'durian-diff/diff';
import { renderDiff } from 'durian-diff/diff/view';
import 'durian-diff/styles.css';
import { useMemo } from 'react';
import { diffOptions, viewOptions } from './md-diff-options.ts';

/**
 * DURIAN'S OWN DIFF VIEWER (`durian-diff`, v0.12.0), for the changed Markdown / Durian Markdown file of a pull request and of a
 * ferret's change. Provided to the shell (`ShellProvides.markdownDiff`) and loaded at the press of Rendered, with its own
 * stylesheet (scoped under `.fy-dh12`, `vite-durian-diff.ts`), so the chat's Durian stays at its own version and its own sheet.
 *
 * What it draws is a REACT TREE (`renderDiff`), never an HTML string: nothing is set as markup. What it may ask and run is
 * said in `md-diff-options.ts`.
 */
export default function MarkdownDiff(props: MarkdownDiffProps) {
  const { oldText, newText, trust, mode } = props;
  const model = useMemo(() => diffDocuments(oldText ?? '', newText ?? '', diffOptions()), [oldText, newText]);
  const drawn = useMemo(() => renderDiff(model, viewOptions({ trust, mode })), [model, trust, mode]);
  return (
    <div className="fy-dh12 min-w-0 overflow-x-auto" data-md-diff={trust}>
      {drawn}
    </div>
  );
}
