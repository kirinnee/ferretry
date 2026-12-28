import { ExternalLink } from '@ferretry/app/ui';
import { Fragment, useMemo, useState } from 'react';
import { isMarkdownPath, type PullFile } from '../../../contract/index.ts';
import { type DiffHunk, type DiffSide, findLine, parsePatch, takeLines } from '../../../contract/diff-hunks.ts';
import { type HunkColour, hunkColour } from './block-colour.ts';
import { safeGithubUrl } from '../threads/place.ts';
import { type LineExtras, SplitHunk, UnifiedHunk } from './diff-rows.tsx';
import { langFromPath, useHighlight } from '@ferretry/app';
import { RenderedFile } from './rendered-file.tsx';
import type { ContentOf } from './use-pull-content.ts';
import { useWide } from './use-wide.ts';
import { VisibleRuns } from './visible-text.tsx';

/** A diff longer than this many characters waits behind a button, so opening a PR never lays out a huge file by itself. */
const LARGE_PATCH_CHARS = 120_000;

/** How many diff lines a file draws at first, and (doubling) at each "Show more": a long diff costs what is on screen. */
export const FIRST_LINES = 200;

/** A line of a file that somebody is on their way to. */
export interface Reach {
  readonly path: string;
  readonly side: DiffSide;
  readonly line: number | undefined;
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
function Hollow({ file }: { readonly file: PullFile }) {
  const renameOnly = file.status === 'renamed' && file.additions === 0 && file.deletions === 0;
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
  const [budget, setBudget] = useState(FIRST_LINES);
  // The window reaches the line a link led to, however far down it is.
  const needed = useMemo(() => {
    const at = reach?.line === undefined ? undefined : findLine(parsed, reach.side, reach.line);
    if (at === undefined) return 0;
    return parsed.hunks.slice(0, at.hunk).reduce((sum, hunk) => sum + hunk.lines.length, 0) + at.index + 1;
  }, [parsed, reach]);
  const visible = useMemo(() => takeLines(parsed.hunks, Math.max(budget, needed)), [parsed, budget, needed]);
  const lang = langFromPath(path);
  const highlight = useHighlight(lang);
  // Colour is worked out for a hunk WHOLE and kept while the window grows: "Show more" only draws more rows. Cutting the
  // hunk at the window would recolour the lines already shown (and drop it all once the text passes the highlighter's limit).
  const colourOfHunk = useMemo(() => {
    const held = new Map<DiffHunk, HunkColour>();
    return (index: number): HunkColour | undefined => {
      const whole = parsed.hunks[index];
      if (whole === undefined) return undefined;
      const known = held.get(whole);
      if (known !== undefined) return known;
      const made = hunkColour(whole, lang, highlight);
      held.set(whole, made);
      return made;
    };
  }, [parsed, lang, highlight]);
  return (
    <>
      <div className="overflow-x-auto" data-diff-body={split ? 'split' : 'unified'}>
        {visible.hunks.map((hunk, index) =>
          split ? (
            <SplitHunk
              colour={colourOfHunk(index)}
              extras={extras}
              hunk={hunk}
              key={hunk.header + hunk.oldStart}
              lang={lang}
              path={path}
            />
          ) : (
            <UnifiedHunk
              colour={colourOfHunk(index)}
              extras={extras}
              hunk={hunk}
              key={hunk.header + hunk.oldStart}
              lang={lang}
              path={path}
            />
          ),
        )}
      </div>
      {visible.hidden === 0 ? null : (
        <p className="m-0 px-3 py-2 text-meta text-muted" data-diff-more={visible.hidden}>
          {visible.hidden.toLocaleString('en-US')} more lines in this file.{' '}
          <button
            className="bg-transparent p-0 text-accent hover:underline"
            onClick={() => setBudget(value => Math.max(value, needed) * 2)}
            type="button"
          >
            Show more
          </button>
        </p>
      )}
      {parsed.omitted === 0 ? null : (
        <p className="m-0 px-3 py-2 text-meta text-warn" data-diff-omitted={parsed.omitted}>
          {parsed.omitted.toLocaleString('en-US')} more lines are too many to show here.{' '}
          <GithubLink label="See the rest on GitHub" url={url} />
        </p>
      )}
    </>
  );
}

/** The two ways to read a changed Markdown file: its raw diff (first, always) or both versions drawn as Markdown. */
function ViewToggle({
  view,
  onView,
}: {
  readonly view: 'raw' | 'rendered';
  readonly onView: (view: 'raw' | 'rendered') => void;
}) {
  return (
    <fieldset
      aria-label="How to show this file"
      className="m-0 flex min-w-0 items-center gap-1 border-0 p-0 text-meta"
      data-diff-view-toggle=""
    >
      {(['raw', 'rendered'] as const).map(choice => (
        <button
          aria-pressed={view === choice}
          className={
            view === choice
              ? 'rounded-sm bg-surface px-1.5 text-fg underline'
              : 'rounded-sm bg-transparent px-1.5 text-muted hover:underline'
          }
          data-diff-view={choice}
          key={choice}
          onClick={() => onView(choice)}
          type="button"
        >
          {choice === 'raw' ? 'Raw diff' : 'Rendered'}
        </button>
      ))}
    </fieldset>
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
  /** Reads a Markdown file's old and new text (P13). Absent: no rendered view is offered. */
  readonly contentOf?: ContentOf | undefined;
}) {
  const markdown = contentOf !== undefined && isMarkdownPath(file.path);
  // Raw first, and per file: the choice is not kept anywhere.
  const [view, setView] = useState<'raw' | 'rendered'>('raw');
  const large = (file.patch?.length ?? 0) > LARGE_PATCH_CHARS;
  const [open, setOpen] = useState(!viewed);
  const [showLarge, setShowLarge] = useState(false);
  const [reached, setReached] = useState<Reach | undefined>(undefined);
  if (reach !== reached) {
    setReached(reach);
    if (reach !== undefined) {
      setOpen(true);
      setView('raw');
      setShowLarge(true);
    }
  }
  // On a phone the path takes the header's first row and its numbers and tick the second, the same in every card.
  const wide = useWide();
  const title = file.previousPath === undefined ? file.path : `${file.previousPath} → ${file.path}`;
  return (
    <section
      aria-label={file.path}
      className="min-w-0 overflow-hidden rounded-panel border border-border-soft bg-surface"
      data-diff-file={file.path}
      data-viewed={viewed ? 'true' : 'false'}
      id={anchor}
    >
      <header className="flex flex-wrap items-center gap-x-sm gap-y-1 border-b border-border-soft bg-code-bg px-3 py-1.5">
        <button
          aria-expanded={open}
          className="flex-1 bg-transparent p-0 text-left font-mono text-cell text-fg"
          onClick={() => setOpen(value => !value)}
          // Inline: the shell gives every button a touch-target minimum width that a utility class does not beat. A path asks
          // for room to wrap after a slash before the file's numbers take the line, and breaks inside a name only as a last resort.
          style={{ minWidth: '12rem', overflowWrap: 'anywhere', ...(wide ? {} : { flexBasis: '100%' }) }}
          title={title}
          type="button"
        >
          <span aria-hidden="true" className="pr-1 text-faint">
            {open ? '▾' : '▸'}
          </span>
          <bdi>
            <BreakablePath text={title} />
          </bdi>
        </button>
        <span className="text-meta text-faint">{STATUS_WORD[file.status]}</span>
        {markdown ? <ViewToggle onView={setView} view={view} /> : null}
        {file.additions === 0 && file.deletions === 0 ? null : (
          <>
            <span className="text-meta tabular-nums text-ok">+{file.additions}</span>
            <span className="text-meta tabular-nums text-err">−{file.deletions}</span>
          </>
        )}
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
      {!open ? null : markdown && view === 'rendered' ? (
        <RenderedFile contentOf={contentOf} file={file} />
      ) : file.patch === undefined || file.patch === '' ? (
        <Hollow file={file} />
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
