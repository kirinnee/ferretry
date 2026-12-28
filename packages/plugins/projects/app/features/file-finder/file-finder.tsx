/**
 * A PROJECT'S FILE FINDER (&F6061 U7): search the names of every file in a registered project folder that Git does not
 * ignore, from the project page. The daemon owns the index and the search; this draws what it answers.
 *
 * What a person sees is exactly what the daemon says it could see: the coverage banner (where a bound bit, which folders
 * hold the most files, what was skipped), "Updating…" while a newer index is being built, and a Rescan button. An empty
 * result over a partial index never says there is nothing there (`emptyResultSentence`).
 *
 * A row OPENS the file in the file view of the ferret working in the project (the ferret page, `?file=`), and a small
 * button copies its absolute path; with no ferret there is no gated view to open it in, so the row copies the path.
 * Opening a file's content is the ferret file page's read, which re-checks every path; the finder is names only.
 */
import { Loading, RouteLink, Spinner } from '@ferretry/app/ui';
import { Check, Copy, File, RefreshCw, Search } from 'lucide-react';
import { useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import { relativeTime } from '../../lib/folders.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { projectPath } from '../../lib/paths.ts';
import { fileHref } from '../file-reader/file-address.ts';
import {
  absolutePath,
  coverageBanner,
  emptyResultSentence,
  foldersLine,
  matchCountLine,
  searchText,
  splitPath,
} from './finder-model.ts';
import { type FileFinderTimings, useFileFinder } from './use-file-finder.ts';

/** Puts text on the clipboard, saying whether it did; a browser without one (or one that refuses) is not an error. */
const copyText = async (text: string): Promise<boolean> => {
  try {
    await globalThis.navigator?.clipboard?.writeText(text);
    return globalThis.navigator?.clipboard !== undefined;
  } catch {
    return false;
  }
};

/** The daemon's sentence inside one of the finder's own: the full stop at its end is the finder's. */
const inSentence = (words: string): string => words.replace(/\.$/u, '');

export interface FileFinderProps {
  readonly client: ProjectsClient;
  readonly project: Pick<ProjectInfo, 'id' | 'path'>;
  /** What the box starts with (an address's `?find=`). */
  readonly initialQuery?: string;
  readonly timings?: FileFinderTimings;
  /** The wall clock, for "updated 3m ago". */
  readonly now?: () => number;
  /**
   * The machine this project is on. A chosen file opens in the project's own Files tab (`?tab=files&file=`), whatever ferrets
   * work here; without it (a finder drawn outside a project page) a row copies the path.
   */
  readonly daemon?: string | null;
  readonly onNavigate?: (to: string) => void;
}

/** What the card says while the first list of files is being built (the first visit after a start can take several seconds). */
const LOOKING_WORDS = 'Looking through this project’s files…';

export function FileFinder({
  client,
  project,
  initialQuery = '',
  timings,
  now = Date.now,
  daemon = null,
  onNavigate,
}: FileFinderProps) {
  const [query, setQuery] = useState(initialQuery);
  const [copied, setCopied] = useState<string | null>(null);
  const finder = useFileFinder(client, project.id, query, timings);
  const { answer } = finder;

  if (answer === null) {
    if (finder.error !== null)
      return (
        <div className="grid gap-xs" data-finder-state="failed">
          <p className="m-0 text-meta text-warn" role="status" data-finder-error="">
            Could not read this project’s files: {finder.error}
          </p>
          <button type="button" className="kt-btn kt-btn--sm w-fit" onClick={finder.rescan}>
            Try again
          </button>
        </div>
      );
    return (
      <div className="grid gap-xs" data-finder-state="loading" aria-busy="true">
        <Loading kind="bar" label={LOOKING_WORDS} />
        {/* The bar is only a thin line at the top of the window and its label is not drawn: the card says it in its own text. */}
        <p className="m-0 text-meta text-muted" data-finder-looking="" role="status">
          {LOOKING_WORDS}
        </p>
      </div>
    );
  }

  const banner = coverageBanner(answer.index, answer.reduced);
  const folders = banner === null ? null : foldersLine(banner.folders);
  const counted = matchCountLine(answer, finder.answeredFor !== null && finder.answeredFor !== '');
  const settled = finder.answeredFor !== null && !finder.loading;
  const built = relativeTime(answer.index.builtAt, now());

  const copy = (path: string): void => {
    void copyText(absolutePath(project.path, path)).then(done => setCopied(done ? path : null));
  };

  return (
    <div className="grid gap-sm" data-finder-state="ready" data-finder-coverage={answer.index.coverage}>
      <div className="flex min-w-0 items-stretch gap-xs">
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">Search files in this project</span>
          <Search
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-faint"
            size={14}
            aria-hidden="true"
          />
          <input
            className="kt-input min-h-control w-full"
            // Inline, because `.kt-input`'s own padding is not in a layer and would beat a utility class.
            style={{ paddingInlineStart: '1.9rem' }}
            type="search"
            value={query}
            placeholder="Find a file"
            autoComplete="off"
            spellCheck={false}
            onChange={event => {
              setQuery(event.target.value);
              setCopied(null);
            }}
            data-finder-input=""
          />
        </label>
        <button
          type="button"
          className="kt-btn min-h-control shrink-0 justify-center"
          // Inline (see the input): the width of "Rescan" and "Updating…" must be one width, so the box beside it never moves.
          // `height: auto` lets the row's stretch make it as tall as the box beside it (`.kt-btn` fixes its own height).
          style={{ minWidth: '9rem', height: 'auto' }}
          // Busy, not dimmed: `aria-disabled` keeps the button's own colours (and its spinner) readable, and the click is ignored.
          onClick={finder.rebuilding ? undefined : finder.rescan}
          aria-disabled={finder.rebuilding}
          data-finder-rescan=""
        >
          {finder.rebuilding ? <Spinner size={15} /> : <RefreshCw size={15} aria-hidden="true" />}{' '}
          {finder.rebuilding ? 'Updating…' : 'Rescan'}
        </button>
      </div>

      <label className="flex min-h-control w-fit items-center gap-sm text-ui text-fg">
        <input
          type="checkbox"
          className="size-4 shrink-0 accent-accent"
          checked={finder.showHidden}
          onChange={event => finder.setShowHidden(event.target.checked)}
          data-finder-show-hidden=""
        />
        Show hidden files
      </label>

      <p className="m-0 text-meta text-muted" data-finder-built="">
        {answer.index.indexed.toLocaleString('en-US')} {answer.index.indexed === 1 ? 'file' : 'files'} indexed · updated{' '}
        {built}
      </p>

      {banner !== null && (
        <section
          className="grid gap-1 rounded-panel border border-border-strong bg-surface-2 p-panel text-meta leading-base text-fg"
          aria-label="What the index could see"
          data-finder-banner={banner.kind}
        >
          {banner.headline !== null && <p className="m-0 font-medium">{banner.headline}</p>}
          {folders !== null && <p className="m-0 text-muted">{folders}</p>}
          {banner.skipped !== null && <p className="m-0 text-muted">{banner.skipped}</p>}
          {banner.tip !== null && <p className="m-0 text-muted">{banner.tip}</p>}
        </section>
      )}

      {finder.refused !== null ? (
        <p className="m-0 text-meta text-warn" role="alert" data-finder-refused="">
          Could not check whether the update finished: {inSentence(finder.refused)}. It may still be running on the
          daemon. Showing the last answer; press Rescan to update again.
        </p>
      ) : (
        finder.error !== null && (
          <p className="m-0 text-meta text-warn" role="status" data-finder-error="">
            Could not refresh: {inSentence(finder.error)}. Showing the last answer.
          </p>
        )
      )}

      {answer.files.length === 0 ? (
        settled && (
          <p className="m-0 text-meta text-muted" role="status" data-finder-empty="">
            {emptyResultSentence(finder.answeredFor ?? '', answer.index)}
          </p>
        )
      ) : (
        <ul
          className="m-0 grid list-none gap-0 p-0"
          aria-label="Matching files"
          aria-busy={finder.loading}
          data-finder-results=""
        >
          {answer.files.map(file => {
            const { folder, name } = splitPath(file.path);
            const rowClass =
              'grid min-h-control w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-xs rounded-control px-xs py-1 text-left hover:bg-surface-2 focus-visible:bg-surface-2';
            const label = (
              <>
                <File className="shrink-0 text-faint" size={14} aria-hidden="true" />
                <span className="min-w-0 truncate text-ui">
                  <span className="font-medium text-fg">{name}</span>
                  {folder !== '' && <span className="mono ml-xs text-2xs text-muted">{folder}</span>}
                </span>
                {copied === file.path && (
                  <span className="flex items-center gap-1 text-2xs text-accent" role="status">
                    <Check size={12} aria-hidden="true" /> Copied
                  </span>
                )}
              </>
            );
            // The row OPENS the file in the project's own Files tab (the daemon reads it behind the list's privacy rules); a
            // small button beside it still copies the path. Outside a project page, copying the path is all a name can do.
            return daemon === null ? (
              <li key={file.path} className="min-w-0">
                <button
                  type="button"
                  className={rowClass}
                  onClick={() => copy(file.path)}
                  aria-label={`Copy the path of ${file.path}`}
                  data-finder-row={file.path}
                >
                  {label}
                </button>
              </li>
            ) : (
              <li key={file.path} className="flex min-w-0 items-center gap-xs">
                <RouteLink
                  to={fileHref(projectPath(daemon, project.id), file.path, undefined, searchText(query))}
                  {...(onNavigate === undefined ? {} : { onNavigate })}
                  className={`${rowClass} flex-1 text-fg no-underline`}
                  aria-label={`Open ${file.path}`}
                  data-finder-row={file.path}
                  data-finder-opens="project"
                >
                  {label}
                </RouteLink>
                <button
                  type="button"
                  className="kt-btn min-h-control shrink-0 justify-center"
                  // Inline, as Rescan's (`.kt-btn` fixes its own height): as tall as a row, and wide enough for a thumb.
                  style={{ minWidth: '2.5rem', height: 'auto' }}
                  onClick={() => copy(file.path)}
                  aria-label={`Copy the path of ${file.path}`}
                  data-finder-copy={file.path}
                >
                  <Copy size={13} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {counted !== null && (
        <p className="m-0 text-meta text-muted" data-finder-count="">
          {counted} Type more to narrow them.
        </p>
      )}

      <p className="m-0 text-meta text-faint" data-finder-private="">
        Private files are never listed here.
      </p>
    </div>
  );
}
