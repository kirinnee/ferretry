import { langFromPath } from '@ferretry/app';
import { isPicturePath } from '@ferretry/std';
import {
  Button,
  type DiffHunk,
  DiffLines,
  type DiffSide,
  diffView,
  ExternalLink,
  type LineExtras,
  parsePatch,
  useDiffView,
  VisibleRuns,
} from '@ferretry/app/ui';
import { Fragment, useMemo, useState } from 'react';
import { isMarkdownPath, type PullFile } from '../../../contract/index.ts';
import { stillThere } from '../../lib/quoted-words.ts';
import { safeGithubUrl } from '../threads/place.ts';
import { RenderedFile, RenderedPicture } from './rendered-file.tsx';
import type { ContentOf } from './use-pull-content.ts';
import { useWide } from './use-wide.ts';

/** A diff longer than this many characters waits behind a button, so opening a PR never lays out a huge file by itself. */
const LARGE_PATCH_CHARS = 120_000;

/** The lines of a file that somebody is on their way to: `from` to `line`, or `line` alone. */
export interface Reach {
  readonly path: string;
  readonly side: DiffSide;
  readonly from?: number | undefined;
  readonly line: number | undefined;
  /** What the quote that led here says stands on them. */
  readonly words?: string | undefined;
}

/** So many lines down at most stands what is said of the asked lines: they are brought into the middle, and it must be in sight with them. */
const SAID_AFTER = 8;

/** What this change holds of the asked lines, in its order: nothing, when the change has moved on since. */
const askedLines = (
  hunks: readonly DiffHunk[],
  { side, from, line }: Reach,
): readonly { readonly number: number; readonly text: string }[] =>
  line === undefined
    ? []
    : hunks.flatMap(hunk =>
        hunk.lines.flatMap(each => {
          const number = side === 'left' ? each.oldLine : each.newLine;
          return number !== undefined && number >= (from ?? line) && number <= line
            ? [{ number, text: each.text }]
            : [];
        }),
      );

/** Said where the asked lines would stand. A quote keeps its numbers, and a later push moves the lines. `hollow`: the file came without any. */
function LinesGone({
  reach,
  url,
  hollow = false,
}: {
  readonly reach: Reach;
  readonly url: string | undefined;
  readonly hollow?: boolean;
}) {
  const { from, line = 0, side } = reach;
  const many = from !== undefined && from < line;
  const [one, more] = side === 'left' ? ['Old line', 'Old lines'] : ['Line', 'Lines'];
  const which = many ? `${more} ${String(from)}-${String(line)}` : `${one} ${String(line)}`;
  return (
    <p className="m-0 px-3 py-2 text-meta leading-base text-warn" data-diff-gone={reach.path} role="status">
      {hollow ? (
        // Why, and the way to GitHub, stand right under it.
        `${which} cannot be shown here.`
      ) : (
        <>
          {which} {many ? 'are' : 'is'} not in the changes shown here. A newer push may have moved{' '}
          {many ? 'them' : 'it'}. <GithubLink label="Open the file on GitHub" url={url} />
        </>
      )}
    </p>
  );
}

/** Said under the asked lines when they stand in the change with other words than the quote that led here has. */
function WordsMoved({ path }: { readonly path: string }) {
  return (
    // Not a line of the file: words marked over it quote the lines around it.
    <p
      className="m-0 px-3 py-2 font-ui text-meta leading-base text-warn"
      data-compose-extras=""
      data-diff-moved={path}
      role="status"
    >
      The quoted words are not on these lines. A newer push may have changed or moved them.
    </p>
  );
}

const STATUS_WORD: Readonly<Record<PullFile['status'], string>> = {
  added: 'Added',
  removed: 'Deleted',
  modified: 'Modified',
  renamed: 'Renamed',
  copied: 'Copied',
  changed: 'Changed',
  unchanged: 'Unchanged',
};

/** "Open on GitHub", only for an address that is `https://github.com`: a file's `url` is data from GitHub, never trusted as is. */
function GithubLink({ url, label }: { readonly url: string | undefined; readonly label: string }) {
  const href = url === undefined ? undefined : safeGithubUrl(url);
  return href === undefined ? null : (
    <ExternalLink className="text-accent underline-offset-4 hover:underline" href={href}>
      {label}
    </ExternalLink>
  );
}

/** What a file with no hunks to draw says, and why: GitHub sends no `patch` for a binary or a very large file. */
function Hollow({ file, onDrawn }: { readonly file: PullFile; readonly onDrawn: (() => void) | undefined }) {
  const renameOnly = file.status === 'renamed' && file.additions === 0 && file.deletions === 0;
  if (onDrawn !== undefined && !renameOnly)
    return (
      <p className="m-0 flex flex-wrap items-center gap-sm px-3 py-2 text-meta text-muted" data-diff-hollow="picture">
        A picture has no lines to show.
        <Button onClick={onDrawn} size="sm">
          Show Rendered
        </Button>
        <GithubLink label="Open on GitHub" url={file.url} />
      </p>
    );
  return (
    <p className="m-0 px-3 py-2 text-meta leading-base text-muted" data-diff-hollow={file.status}>
      {renameOnly
        ? 'Renamed with no changes to its content.'
        : file.additions === 0 && file.deletions === 0
          ? 'No text changes to show (a binary file, or only its mode changed).'
          : 'Too large or binary to show here.'}{' '}
      <GithubLink label="Open on GitHub" url={file.url} />
    </p>
  );
}

/** The hunks of one file's patch: parsed once when first drawn, drawn a window of lines at a time. */
function DiffBody({
  path,
  url,
  patch,
  split,
  extras,
  reach,
}: {
  readonly reach: Reach | undefined;
  readonly path: string;
  readonly url: string | undefined;
  readonly patch: string;
  readonly split: boolean;
  readonly extras: LineExtras | undefined;
}) {
  const parsed = useMemo(() => parsePatch(patch), [patch]);
  const { wrap } = useDiffView();
  const asked = useMemo(() => (reach === undefined ? [] : askedLines(parsed.hunks, reach)), [parsed, reach]);
  // The window is drawn as far as the last of them.
  const last = asked.at(-1)?.number;
  const upTo = useMemo(
    () => (reach === undefined || last === undefined ? undefined : { side: reach.side, line: last }),
    [reach, last],
  );
  const words = reach?.words;
  const saidAt = useMemo(
    () =>
      words === undefined ||
      asked.length === 0 ||
      stillThere(
        asked.map(({ text }) => text),
        words,
      )
        ? undefined
        : asked[Math.min(asked.length, SAID_AFTER) - 1]?.number,
    [asked, words],
  );
  const side = reach?.side;
  const under = useMemo<LineExtras | undefined>(
    () =>
      saidAt === undefined
        ? extras
        : at => (
            <>
              {at.side === side && at.line === saidAt ? <WordsMoved path={path} /> : null}
              {extras?.(at)}
            </>
          ),
    [saidAt, side, extras, path],
  );
  return (
    <>
      {reach?.line !== undefined && last === undefined ? <LinesGone reach={reach} url={url} /> : null}
      <DiffLines
        extras={under}
        hunks={parsed.hunks}
        lang={langFromPath(path)}
        path={path}
        reach={upTo}
        split={split}
        wrap={wrap}
      />
      {parsed.omitted === 0 ? null : (
        <p className="m-0 px-3 py-2 text-meta text-warn" data-diff-omitted={parsed.omitted}>
          {parsed.omitted.toLocaleString('en-US')} more lines are too many to show here.{' '}
          <GithubLink label="See the rest on GitHub" url={url} />
        </p>
      )}
    </>
  );
}

export function DiffFile({
  file,
  anchor,
  split,
  viewed,
  onViewed,
  extras,
  contentOf,
  reach,
}: {
  /** A line of THIS file to reach: the file is shown open and as a diff, whatever was folded. */
  readonly reach?: Reach | undefined;
  readonly file: PullFile;
  /** The card's element id, so the tree can scroll to it: unique per file in the list, whatever the paths look like. */
  readonly anchor: string;
  readonly split: boolean;
  readonly viewed: boolean;
  readonly onViewed: (viewed: boolean) => void;
  readonly extras?: LineExtras | undefined;
  /** Reads a file's old and new version where it can be drawn (P13). Absent: nothing is. */
  readonly contentOf?: ContentOf | undefined;
}) {
  const { drawn, split: wanted } = useDiffView();
  const picture = contentOf !== undefined && isPicturePath(file.path);
  // A line somebody is on their way to is a line of the code: this file shows it until the reader chooses again.
  const [asCode, setAsCode] = useState(false);
  const [chosen, setChosen] = useState(drawn);
  if (chosen !== drawn) {
    setChosen(drawn);
    setAsCode(false);
  }
  const large = (file.patch?.length ?? 0) > LARGE_PATCH_CHARS;
  const [open, setOpen] = useState(!viewed);
  const [showLarge, setShowLarge] = useState(false);
  const [reached, setReached] = useState<Reach | undefined>(undefined);
  if (reach !== reached) {
    setReached(reach);
    if (reach !== undefined) {
      setOpen(true);
      setAsCode(true);
      setShowLarge(true);
    }
  }
  // On a phone the numbers stand right under the path, in the same button, so the two lines share one touch target's height.
  const wide = useWide();
  const title = file.previousPath === undefined ? file.path : `${file.previousPath} → ${file.path}`;
  // Durian's viewer has a frame, a head and controls of its own: of this card only the row of the file stands over it, with no frame round both.
  const viewer = open && drawn && !asCode && contentOf !== undefined && !picture && isMarkdownPath(file.path);
  const numbers = (
    <>
      <span className="text-meta text-faint">{STATUS_WORD[file.status]}</span>
      {file.additions === 0 && file.deletions === 0 ? null : (
        <>
          <span className="text-meta tabular-nums text-ok">+{file.additions}</span>
          <span className="text-meta tabular-nums text-err">−{file.deletions}</span>
        </>
      )}
    </>
  );
  return (
    <section
      aria-label={file.path}
      className={
        viewer
          ? 'grid min-w-0 grid-cols-[minmax(0,1fr)] gap-xs'
          : 'min-w-0 overflow-hidden rounded-panel border border-border-soft bg-surface'
      }
      data-diff-file={file.path}
      data-viewed={viewed ? 'true' : 'false'}
      id={anchor}
    >
      <header
        className={`flex flex-wrap items-center gap-x-sm gap-y-1 border-border-soft bg-code-bg px-3 py-1.5 ${viewer ? 'rounded-panel border' : 'border-b'}`}
      >
        <button
          aria-expanded={open}
          className="flex-1 bg-transparent p-0 text-left font-mono text-cell text-fg"
          onClick={() => setOpen(value => !value)}
          // Inline: the shell gives every button a touch-target minimum width that a utility class does not beat. A path asks
          // for room to wrap after a slash before the file's numbers take the line, and breaks inside a name only as a last resort.
          style={{ minWidth: '12rem', overflowWrap: 'anywhere' }}
          title={title}
          type="button"
        >
          <span aria-hidden="true" className="pr-1 text-faint">
            {open ? '▾' : '▸'}
          </span>
          <bdi>
            <BreakablePath text={title} />
          </bdi>
          {wide ? null : (
            <span className="flex gap-sm font-ui" data-diff-numbers="">
              {numbers}
            </span>
          )}
        </button>
        {wide ? numbers : null}
        <label className="flex cursor-pointer items-center gap-1 text-meta text-muted">
          <input
            checked={viewed}
            onChange={event => {
              onViewed(event.currentTarget.checked);
              setOpen(!event.currentTarget.checked);
            }}
            type="checkbox"
          />
          Viewed
        </label>
      </header>
      {!open ? null : drawn && !asCode && contentOf !== undefined && picture ? (
        <RenderedPicture
          contentOf={contentOf}
          file={file}
          foot={<GithubLink label="Open on GitHub" url={file.url} />}
          split={split}
        />
      ) : viewer ? (
        <RenderedFile contentOf={contentOf} file={file} mode={wanted ? undefined : 'unified'} />
      ) : file.patch === undefined || file.patch === '' ? (
        <>
          {reach?.line === undefined ? null : <LinesGone hollow reach={reach} url={file.url} />}
          <Hollow
            file={file}
            onDrawn={
              picture
                ? () => {
                    diffView.set({ drawn: true });
                    // Also when Rendered was chosen all along, and only the way to a line had this file show its code.
                    setAsCode(false);
                  }
                : undefined
            }
          />
        </>
      ) : large && !showLarge ? (
        <p className="m-0 px-3 py-2 text-meta text-muted">
          This is a large diff.{' '}
          <button
            className="bg-transparent p-0 text-accent hover:underline"
            onClick={() => setShowLarge(true)}
            type="button"
          >
            Show it anyway
          </button>
        </p>
      ) : (
        <DiffBody reach={reach} extras={extras} patch={file.patch} path={file.path} split={split} url={file.url} />
      )}
    </section>
  );
}

/** A path that wraps after a `/` first, and inside a name only when one name is wider than the line. */
function BreakablePath({ text }: { readonly text: string }) {
  return (
    <>
      {text.split('/').map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of a path never reorder
        <Fragment key={index}>
          {index === 0 ? null : (
            <>
              /<wbr />
            </>
          )}
          <VisibleRuns text={part} />
        </Fragment>
      ))}
    </>
  );
}
