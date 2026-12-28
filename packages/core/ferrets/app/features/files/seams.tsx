/**
 * What the file viewer takes from `@ferretry/app` (the shared highlighter and prose view) plus the one small
 * stand-in the app does not export. Every one is a SAFER subset: a language the registry does not know, or a file over
 * the highlighter's size cap, shows as the daemon's text escaped by React — never more.
 *
 * `useHighlight`, `langFromPath` and `WorkProse` (the shell's one prose view: Durian where it may draw, the shell's Markdown where not) are the app's own, re-exported so the viewer has one import seam. The
 * highlighter skips a file over 60,000 characters and runs on the main thread; the planned reader plugin replaces this view.
 *
 * GAP(app: ExternalLink): today's `features/browser/external-link.tsx` (the "Open links in" setting) is not exported yet;
 * a preview's Open is a plain new-tab anchor.
 */
import { langFromPath, MarkdownDiffView, useHighlight, WorkProse } from '@ferretry/app';
import type { AnchorHTMLAttributes } from 'react';

export { langFromPath, MarkdownDiffView, useHighlight, WorkProse };

/** An outward link: a real anchor that opens a new tab and hands the opened page nothing of this one. */
export const ExternalLink = (props: AnchorHTMLAttributes<HTMLAnchorElement>) => (
  <a {...props} target="_blank" rel="noopener noreferrer" />
);
