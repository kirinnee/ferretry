import { Loading } from '@ferretry/app/ui';
import { useRef } from 'react';
import type { PullContentAnswer, PullFile } from '../../../contract/index.ts';
import { PullFileText } from './pull-file-text.tsx';
import { RenderedDiff } from './rendered-diff.tsx';
import { type ContentOf, type ContentState, usePullContent } from './use-pull-content.ts';
import { useElementWidth } from './use-width.ts';

/** Why a side has no text to draw, in the one plain sentence the person reads. */
const WHY: Readonly<Record<Exclude<PullContentAnswer['kind'], 'text'>, string>> = {
  too_large: 'Too large to render — raw diff only.',
  absent: 'This file is not there to render — raw diff only.',
  unreadable:
    'This file is not plain text, or a part of it had to be left out, so it cannot be rendered — raw diff only.',
};

const wording = (state: ContentState): string | undefined => {
  if (state.status === 'failed') return state.message;
  if (state.status === 'ready' && state.answer.kind !== 'text') return WHY[state.answer.kind];
  return undefined;
};
const textOf = (state: ContentState): string | undefined =>
  state.status === 'ready' && state.answer.kind === 'text' ? state.answer.text : undefined;

/**
 * The rendered view of one changed Markdown file: its old text (at the PR's base commit) and new text (at its head),
 * drawn by {@link RenderedDiff}. An added file has only the new side, a deleted one only the old, a renamed one reads the
 * old text under its old name. Either side that cannot be shown says why and the person still has the raw diff.
 */
export function RenderedFile({ file, contentOf }: { readonly file: PullFile; readonly contentOf: ContentOf }) {
  const box = useRef<HTMLDivElement | null>(null);
  const width = useElementWidth(box);
  const oldPath = file.status === 'added' ? undefined : (file.previousPath ?? file.path);
  const newPath = file.status === 'removed' ? undefined : file.path;
  const before = usePullContent(contentOf, 'base', oldPath);
  const after = usePullContent(contentOf, 'head', newPath);
  const notice = wording(before) ?? wording(after);
  const waiting = before.status === 'loading' || after.status === 'loading';
  return (
    <div data-rendered-file={file.path} ref={box}>
      {waiting ? (
        <Loading kind="page" label="Loading the Markdown…" />
      ) : notice !== undefined ? (
        <p className="m-0 px-3 py-2 text-meta text-muted" data-rendered-notice="" role="status">
          {notice}
        </p>
      ) : (
        <RenderedDiff newText={textOf(after)} oldText={textOf(before)} width={width} />
      )}
    </div>
  );
}

/** A Markdown file at the PR's head that the PR does not change: drawn whole, like its comments. */
export function CommittedMarkdown({ path, contentOf }: { readonly path: string; readonly contentOf: ContentOf }) {
  const state = usePullContent(contentOf, 'head', path);
  const text = textOf(state);
  return (
    <div data-committed-markdown={path}>
      {state.status === 'loading' ? (
        <Loading kind="page" label="Loading the Markdown…" />
      ) : text === undefined ? (
        <p className="m-0 px-3 py-2 text-meta text-muted" data-rendered-notice="" role="status">
          {wording(state) ?? WHY.absent}
        </p>
      ) : (
        <div className="min-w-0 overflow-x-auto px-3 py-2">
          <PullFileText text={text} />
        </div>
      )}
    </div>
  );
}
