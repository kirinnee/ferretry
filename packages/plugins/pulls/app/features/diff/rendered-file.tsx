import { Loading, type PictureAnswer, type PictureSide, PictureSides, useNear } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useRef } from 'react';
import type { PullContentAnswer, PullFile } from '../../../contract/index.ts';
import { PullFileText } from './pull-file-text.tsx';
import { RenderedDiff } from './rendered-diff.tsx';
import { type ContentOf, type ContentState, usePullContent } from './use-pull-content.ts';
import { useElementWidth } from './use-width.ts';

/** Why a side has no text to draw, in the one plain sentence the person reads. A picture is no answer to a Markdown file's name. */
const NOT_SHOWN =
  'This file is not plain text, or a part of it had to be left out, so it cannot be rendered. Choose Code to read its changes.';
const WHY: Readonly<Record<Exclude<PullContentAnswer['kind'], 'text'>, string>> = {
  too_large: 'Too large to render. Choose Code to read its changes.',
  absent: 'This file is not there to render. Choose Code to read its changes.',
  unreadable: NOT_SHOWN,
  picture: NOT_SHOWN,
  too_large_to_draw: NOT_SHOWN,
};

const wording = (state: ContentState): string | undefined => {
  if (state.status === 'failed') return state.message;
  if (state.status === 'ready' && state.answer.kind !== 'text') return WHY[state.answer.kind];
  return undefined;
};
const textOf = (state: ContentState): string | undefined =>
  state.status === 'ready' && state.answer.kind === 'text' ? state.answer.text : undefined;

/** The names a changed file had before and has now: an added one has no "before", a deleted one no "after". */
const namesOf = (file: PullFile): { readonly before: string | undefined; readonly after: string | undefined } => ({
  before: file.status === 'added' ? undefined : (file.previousPath ?? file.path),
  after: file.status === 'removed' ? undefined : file.path,
});

/** The rendered view of one changed picture: the file at the PR's base commit and at its head, each read through the daemon. */
export function RenderedPicture({
  file,
  contentOf,
  split,
  foot,
}: {
  readonly file: PullFile;
  readonly contentOf: ContentOf;
  readonly split: boolean;
  readonly foot: ReactNode;
}) {
  const { before, after } = namesOf(file);
  const read = useCallback(
    async (side: PictureSide): Promise<PictureAnswer> => {
      const answer = side === 'old' ? await contentOf('base', before ?? '') : await contentOf('head', after ?? '');
      return answer.kind === 'text' ? { kind: 'unreadable' } : answer;
    },
    [contentOf, before, after],
  );
  return (
    <div data-rendered-picture={file.path}>
      <PictureSides after={after} before={before} foot={foot} read={read} split={split} />
    </div>
  );
}

/**
 * The rendered view of one changed Markdown file: its old text (at the PR's base commit) and new text (at its head),
 * drawn by {@link RenderedDiff}. An added file has only the new side, a deleted one only the old, a renamed one reads the
 * old text under its old name. Either side that cannot be shown says why and the person still has the diff. Read when it comes near the screen.
 */
export function RenderedFile({
  file,
  contentOf,
  mode,
}: {
  readonly file: PullFile;
  readonly contentOf: ContentOf;
  readonly mode: 'unified' | undefined;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const width = useElementWidth(box);
  const near = useNear(box);
  const names = namesOf(file);
  const before = usePullContent(contentOf, 'base', near ? names.before : undefined);
  const after = usePullContent(contentOf, 'head', near ? names.after : undefined);
  const notice = wording(before) ?? wording(after);
  const waiting = before.status === 'loading' || after.status === 'loading';
  return (
    <div className="min-w-0" data-rendered-file={file.path} ref={box}>
      {!near ? (
        <div className="min-h-48" />
      ) : waiting ? (
        <Loading kind="page" label="Loading the Markdown…" />
      ) : notice !== undefined ? (
        <p className="m-0 px-3 py-2 text-meta text-muted" data-rendered-notice="" role="status">
          {notice}
        </p>
      ) : (
        <RenderedDiff newText={textOf(after)} mode={mode} oldText={textOf(before)} width={width} />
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
