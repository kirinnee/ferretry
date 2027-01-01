import {
  DiffViewBar,
  type PictureAnswer,
  type PictureSide,
  PictureSides,
  useDiffView,
  useSplitRoom,
} from '@ferretry/app/ui';
import { isPicturePath } from '@ferretry/std';
import { useCallback } from 'react';
import { callFailure } from '../../lib/client.ts';
import { fsApi } from './files-api.ts';
import { inertMasks } from './files-model.ts';
import { useFsResource } from './files-resource.ts';
import { fileRefusal } from './files-tab-model.ts';
import { Failed, Loading, Note } from './files-views.tsx';
import { type FilesScope, scopeKey } from './scope.ts';
import { MarkdownDiffView, WorkProse } from './seams.tsx';
import type { FsFile } from './wire.ts';

/** Code or Rendered, over a change that shows no lines. */
export const DrawnBar = () => (
  <div className="kt-fs-diff-bar">
    <DiffViewBar drawable lines={false} room={false} />
  </div>
);

/** A file that is not there on one side (added, deleted) is an answer like any other. */
const orAbsent = async <T,>(read: Promise<T>): Promise<T | 'absent'> => {
  try {
    return await read;
  } catch (error) {
    if (callFailure(error)?.status === 404) return 'absent';
    throw error;
  }
};

const pictureOf = (file: FsFile): PictureAnswer =>
  file.base64 !== undefined && file.redacted !== true && file.base64 !== ''
    ? { kind: 'picture', base64: file.base64 }
    : { kind: file.tooLarge === true ? 'too_large' : 'unreadable' };

function MarkdownSide({
  label,
  path,
  side,
  revision,
  scope,
}: {
  readonly label: string;
  readonly path: string;
  readonly side: PictureSide;
  readonly revision: number;
  readonly scope: FilesScope;
}) {
  const key = `drawn:${side}:${scopeKey(scope)}:${path}:${String(revision)}`;
  const text = useFsResource<FsFile | 'absent'>(
    key,
    useCallback(
      (signal, press) => orAbsent(fsApi.file(scope, path, side === 'old' ? 'head' : undefined, signal, press)),
      [scope, path, side],
    ),
  );
  const { data } = text;
  const refusal = data === null || data === 'absent' ? null : fileRefusal(data);
  return (
    <section aria-label={label} className="kt-fs-drawn-side" data-drawn-side={side}>
      <h4 className="m-0 text-meta font-normal text-faint">{label}</h4>
      {data === null ? (
        text.error === null ? (
          <Loading kind="panel" what="the Markdown" />
        ) : (
          <Failed error={text.error} onRetry={text.reload} what="the Markdown" />
        )
      ) : data === 'absent' ? (
        <Note role="status">{side === 'old' ? 'This file is new.' : 'This file was deleted.'}</Note>
      ) : refusal === null ? (
        <div className="kt-fs-md">
          <WorkProse
            docKey={key}
            fileKey={`${side}:${path}`}
            text={data.redacted ? inertMasks(data.content ?? '') : (data.content ?? '')}
          />
        </div>
      ) : (
        <Note role="status" tone="warn">
          {refusal}
        </Note>
      )}
    </section>
  );
}

/** The two sides of a changed Markdown file, each drawn on its own, Before beside After where there is room. */
const BeforeAfter = ({
  beside,
  path,
  revision,
  scope,
}: {
  readonly beside: boolean;
  readonly path: string;
  readonly revision: number;
  readonly scope: FilesScope;
}) => (
  <div className={beside ? 'grid grid-cols-2 divide-x divide-border-soft' : 'grid divide-y divide-border-soft'}>
    {(['old', 'new'] as const).map(side => (
      <MarkdownSide
        key={side}
        label={side === 'old' ? 'Before' : 'After'}
        path={path}
        revision={revision}
        scope={scope}
        side={side}
      />
    ))}
  </div>
);

/** What one side of the change holds as text for the viewer: its words, nothing (the file is not there on that side), or `null` (not yet, or not readable as text). */
function useSideText(scope: FilesScope, path: string, side: PictureSide, revision: number): string | undefined | null {
  const key = `drawn:${side}:${scopeKey(scope)}:${path}:${String(revision)}`;
  const { data } = useFsResource<FsFile | 'absent'>(
    key,
    useCallback(
      (signal, press) => orAbsent(fsApi.file(scope, path, side === 'old' ? 'head' : undefined, signal, press)),
      [scope, path, side],
    ),
  );
  if (data === null) return null;
  if (data === 'absent') return undefined;
  if (fileRefusal(data) !== null) return null;
  return data.redacted ? inertMasks(data.content ?? '') : (data.content ?? '');
}

/**
 * A changed Markdown file: Durian's own diff viewer as it is, with its own controls, once both sides are read as plain text. It may hold what a
 * ferret read in a stranger's page: nothing is fetched, no author's code runs, a link says where it goes. While a side is being read and when one
 * cannot be shown (too large, not readable), each side stands on its own with its own notes.
 */
function MarkdownChange({
  beside,
  path,
  revision,
  scope,
  unified,
}: {
  readonly beside: boolean;
  readonly path: string;
  readonly revision: number;
  readonly scope: FilesScope;
  /** Somebody chose one column for every diff. */
  readonly unified: boolean;
}) {
  const oldText = useSideText(scope, path, 'old', revision);
  const newText = useSideText(scope, path, 'new', revision);
  const fallback = <BeforeAfter beside={beside} path={path} revision={revision} scope={scope} />;
  if (oldText === null || newText === null || (oldText === undefined && newText === undefined)) return fallback;
  return (
    <MarkdownDiffView
      fallback={fallback}
      mode={unified ? 'unified' : undefined}
      newText={newText}
      oldText={oldText}
      trust="own"
    />
  );
}

/**
 * What a ferret changed in a Markdown file or a picture, drawn: as the last commit has it and as it is on disk now, beside each other where
 * there is room. Read by the file routes the plain view uses, with the same gates.
 */
export const DrawnChange = ({
  path,
  revision,
  scope,
}: {
  readonly path: string;
  /** Moves when the diff was read again: both sides are too. */
  readonly revision: number;
  readonly scope: FilesScope;
}) => {
  const { split } = useDiffView();
  const { box, room } = useSplitRoom(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `revision` is the trigger; the callback does not read it
  const read = useCallback(
    async (side: PictureSide): Promise<PictureAnswer> => {
      const file = await orAbsent(
        fsApi.preview(scope, path, undefined, undefined, side === 'old' ? 'head' : undefined),
      );
      return file === 'absent' ? { kind: 'absent' } : pictureOf(file);
    },
    [scope, path, revision],
  );
  const beside = split && room;
  return (
    <div className="kt-fs-diff" data-drawn-change={path} ref={box}>
      <div className="kt-fs-diff-bar">
        <DiffViewBar drawable lines={false} room={false} />
      </div>
      {isPicturePath(path) ? (
        <PictureSides after={path} before={path} read={read} split={beside} />
      ) : (
        <MarkdownChange beside={beside} path={path} revision={revision} scope={scope} unified={!split} />
      )}
    </div>
  );
};
