/**
 * THE FOLDER EXPLORER: a Windows-Explorer-style picker that starts at the home folder.
 *
 * Presentational on purpose: a listing in, callbacks out, so the unit tier and the screenshot harness drive the shipped
 * component. `folder-picker.tsx` is the half bound to a daemon.
 *
 * - ONE bar (`folder-bar.tsx`): Up and the breadcrumbs, which a pencil turns into a text field in the same box. The tools (New folder,
 *   hidden folders, cards or list) stand in that row from 640 px of the explorer's own width, in one quiet row under it below.
 * - The fence: the explorer never leaves the home folder, and at the home it SAYS so instead of drawing a dead Up.
 * - Card or list, remembered per device (ONE button that shows the other one).
 * - A git badge on repository folders; New folder opens a small window (`new-folder-dialog.tsx`).
 * - Keyboard: arrows move the one highlight, Enter opens it, Backspace goes up, Home/End jump.
 * - NO FLICKER: while the next folder is read the current one stays drawn (`aria-busy`), and a failed read is stated
 *   beside it instead of blanking it.
 */
import { Eye, EyeOff, FolderPlus, LayoutGrid, List, TriangleAlert } from 'lucide-react';
import { type MutableRefObject, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, cn, Spinner } from '@ferretry/app/ui';
import type { FolderEntry, FolderListing } from '../../../contract/index.ts';
import { BROAD_ROOT_WARNING } from '../../lib/registration-model.ts';
import { BAR_HEIGHT, FolderBar } from './folder-bar.tsx';
import { ExplorerEntries } from './explorer-entries.tsx';
import {
  childPath,
  type CommitResult,
  displayPath,
  type ExplorerView,
  type ExplorerViewChoice,
  folderEntries,
  moveHighlight,
  type NavKey,
  parentPath,
  truncationSentence,
} from './explorer-model.ts';
import { NewFolderDialog } from './new-folder-dialog.tsx';

export interface FolderExplorerProps {
  readonly listing: FolderListing | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly view: ExplorerView;
  readonly onViewChange: (choice: ExplorerViewChoice) => void;
  readonly showHidden: boolean;
  readonly onShowHiddenChange: (show: boolean) => void;
  /** Go into a folder, or to a crumb. */
  readonly onOpen: (path: string) => void;
  /** Choose the folder that is open. Omitted when the caller's own button (a stepper's Next) chooses the open folder. */
  readonly onChoose?: (path: string) => void;
  /** Makes a folder in the open one; `null` = made, else the daemon's sentence. */
  readonly onMakeFolder: (name: string) => Promise<string | null>;
  readonly chooseLabel?: string;
  /**
   * Whether the open folder being a broad root (`listing.broad`: the disk, a home, the folder every home sits in) is said out
   * loud. On by default: the picker chooses a project folder. Off for a caller that only picks a place to put something.
   */
  readonly warnBroad?: boolean;
  /**
   * Opens a path that was TYPED and not yet sent, the way Enter does, and answers where it went or the daemon's sentence. Without
   * it a typed path is only opened by Enter or the tick.
   */
  readonly onResolveTyped?: (typed: string) => Promise<CommitResult>;
  /**
   * Filled with the press every choosing button makes (Use this folder here, a stepper's Next outside): it opens a typed path
   * first, and answers the folder to take or the refusal. Never the old folder in silence.
   */
  readonly commitRef?: MutableRefObject<(() => Promise<CommitResult>) | null>;
  /** Whether a typed path is being read for a press right now: a stepper's own Next shows that it waits. */
  readonly onCommitBusyChange?: (busy: boolean) => void;
}

const stale: CommitResult = { ok: false, sentence: '', stale: true };

const NAV_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

/** How many columns the card grid has right now (1 in a list, or where layout is unmeasured). */
const columnsOf = (element: HTMLElement | null, view: ExplorerView): number => {
  if (element === null || view === 'list') return 1;
  const template = globalThis.getComputedStyle?.(element).gridTemplateColumns ?? '';
  return Math.max(1, template.split(' ').filter(Boolean).length);
};

export function FolderExplorer(props: FolderExplorerProps) {
  const { listing, loading, error, view, onViewChange, showHidden, onShowHiddenChange, onOpen, onChoose } = props;
  const headingId = useId();
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState<{ readonly path: string; readonly name: string | null }>({
    path: '',
    name: null,
  });
  const [creating, setCreating] = useState(false);
  // The words typed in the bar and not sent, and the sentence of a refusal that a choosing press got for them.
  const [pending, setPending] = useState<string | null>(null);
  const [commitRefusal, setCommitRefusal] = useState<string | null>(null);
  // ONE press at a time, and a late answer does nothing: every change of mind (another folder, typing on, going back, leaving)
  // moves the epoch on, and an answer that was asked in an older one is dropped.
  const epoch = useRef(0);
  const reading = useRef(false);
  const latchedUntil = useRef(0);
  // The broad-root warning stands for the folder the person PRESSED "choose" on, never on arrival: a first window that opens on the
  // home folder (where everybody starts) must not open with an amber warning before anything was chosen.
  const [warnedPath, setWarnedPath] = useState<string | null>(null);
  const warned = useRef<string | null>(null);
  // The warning stands at the top of a list that may be scrolled far below it, so it is asked INTO VIEW when it comes; only then does it count as
  // seen, and only a seen warning lets the second press go on.
  const broadRef = useRef<HTMLParagraphElement>(null);
  const seen = useRef<string | null>(null);
  const bringWarningIntoView = useCallback(() => {
    const note = broadRef.current;
    if (note === null) return;
    note.scrollIntoView?.({ block: 'center' });
    seen.current = warned.current;
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the effect runs when the warning for the open folder appears.
  useLayoutEffect(() => {
    if (warnedPath !== null && listing?.path === warnedPath) bringWarningIntoView();
  }, [warnedPath, listing?.path, bringWarningIntoView]);
  const [committing, setCommitting] = useState(false);
  // The press is held back at once, but the button only shows its wait mark after 300 ms: a fast read changes nothing to the eye.
  const [showWait, setShowWait] = useState(false);
  const waiting = committing || loading;
  useEffect(() => {
    if (!waiting) {
      setShowWait(false);
      return;
    }
    const timer = setTimeout(() => setShowWait(true), 300);
    return () => clearTimeout(timer);
  }, [waiting]);
  const { onResolveTyped, commitRef, onCommitBusyChange } = props;
  const openPath = listing?.path ?? null;
  const openBroad = listing?.broad === true;
  const openSpelled = listing === null ? '' : displayPath(listing);
  const changedMind = useCallback(() => {
    epoch.current += 1;
    setCommitRefusal(null);
  }, []);
  const onTypedChange = useCallback(
    (typed: string | null) => {
      setPending(typed);
      changedMind();
    },
    [changedMind],
  );
  useEffect(
    () => () => {
      epoch.current += 1;
    },
    [],
  );
  useEffect(() => onCommitBusyChange?.(committing), [committing, onCommitBusyChange]);
  /**
   * Opens the typed words first (when there are any), then answers where it went. `choose` presses (Use this folder, Next) are
   * latched for a moment after they worked, so a double press is one; Enter and the tick are not.
   */
  const run = useCallback(
    async (typed: string | null, mode: 'choose' | 'go'): Promise<CommitResult> => {
      if (openPath === null) return { ok: false, sentence: 'The folder list has not been read yet.' };
      if (reading.current || (mode === 'choose' && Date.now() < latchedUntil.current)) return stale;
      // The list on screen is not the folder that was asked for yet (a tap or Enter is still loading): never take the old one.
      if (mode === 'choose' && typed === null && loading) return stale;
      reading.current = true;
      setCommitting(true);
      epoch.current += 1;
      const mine = epoch.current;
      try {
        const answer: CommitResult =
          typed === null || onResolveTyped === undefined ? { ok: true, path: openPath } : await onResolveTyped(typed);
        if (epoch.current !== mine) return stale;
        if (!answer.ok) {
          const said = answer.sentence.replace(/[.!?]?\s*$/u, '.');
          setCommitRefusal(
            mode === 'choose'
              ? `${said} Nothing was chosen: fix the path, or press the x to keep\u00a0${openSpelled}.`
              : answer.sentence,
          );
          return answer;
        }
        setCommitRefusal(null);
        if (typed !== null) onOpen(answer.path);
        // A broad root (the whole home) that is CHOSEN shows its warning and STAYS with it; the next press goes on.
        // (A press on the open folder itself carries no verdict of its own: the listing's is the one that counts.)
        const broadRoot = answer.broad === true || (typed === null && openBroad);
        if (
          mode === 'choose' &&
          broadRoot &&
          props.warnBroad !== false &&
          (warned.current !== answer.path || seen.current !== answer.path)
        ) {
          warned.current = answer.path;
          setWarnedPath(answer.path);
          // Asked again: the warning may have been scrolled out of sight since.
          bringWarningIntoView();
          // A quick second click must not go past the warning that has just opened.
          latchedUntil.current = Date.now() + 700;
          return stale;
        }
        if (mode === 'choose') latchedUntil.current = Date.now() + 700;
        return answer;
      } finally {
        reading.current = false;
        setCommitting(false);
      }
    },
    // biome-ignore lint/correctness/useExhaustiveDependencies: props.warnBroad is read at the press
    [openPath, openBroad, openSpelled, onResolveTyped, onOpen, loading, props.warnBroad, bringWarningIntoView],
  );
  const commit = useCallback((): Promise<CommitResult> => run(pending, 'choose'), [run, pending]);
  const go = useCallback(
    async (typed: string): Promise<'went' | 'refused' | 'stale'> => {
      if (onResolveTyped === undefined) {
        onOpen(typed);
        return 'went';
      }
      const answer = await run(typed, 'go');
      return answer.ok ? 'went' : answer.stale === true ? 'stale' : 'refused';
    },
    [onResolveTyped, run, onOpen],
  );
  useEffect(() => {
    if (commitRef === undefined) return;
    commitRef.current = commit;
    return () => {
      commitRef.current = null;
    };
  }, [commitRef, commit]);

  if (listing === null) {
    return (
      <div className="grid gap-sm" data-explorer-state={error === null ? 'loading' : 'failed'} aria-busy={loading}>
        {error === null ? (
          <p className="fy-wait-gate m-0 flex items-center gap-xs text-meta text-muted" role="status">
            <Spinner size={14} />
            Reading your home folder…
          </p>
        ) : (
          <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert">
            <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
            Could not read the folders: {error}
          </p>
        )}
      </div>
    );
  }

  const open = (path: string): void => {
    changedMind();
    onOpen(path);
  };
  // The daemon's sentence for a typed path it refused goes under the path box; the old listing stays drawn above it.
  const pathRefusal = commitRefusal;
  const folders = folderEntries(listing);
  // The highlight belongs to the folder it was made in: moving on starts clean, with nothing carried over.
  const highlightedName = highlight.path === listing.path ? highlight.name : null;
  const highlightedIndex = folders.findIndex(entry => entry.name === highlightedName);
  const up = parentPath(listing);
  const idFor = (entry: FolderEntry): string => `${listId}-${entry.name}`;
  const truncated = truncationSentence(listing);
  const home = listing.crumbs[0]?.path ?? listing.path;

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (NAV_KEYS.has(event.key)) {
      event.preventDefault();
      const index = moveHighlight(
        highlightedIndex,
        event.key as NavKey,
        folders.length,
        columnsOf(listRef.current, view),
      );
      setHighlight({ path: listing.path, name: folders[index]?.name ?? null });
    } else if (event.key === 'Enter' && highlightedIndex >= 0) {
      event.preventDefault();
      open(childPath(listing, folders[highlightedIndex] as FolderEntry));
    } else if (event.key === 'Backspace' && up !== null) {
      event.preventDefault();
      open(up);
    }
  };

  return (
    <div
      className="grid min-h-0 gap-sm"
      style={{ containerType: 'inline-size' }}
      data-compact-controls=""
      data-explorer-state="ready"
      aria-busy={loading}
    >
      <div
        className="grid min-w-0 gap-2 [@container(min-width:640px)]:grid-cols-[minmax(0,1fr)_auto] [@container(min-width:640px)]:items-start [@container(min-width:640px)]:gap-sm"
        data-explorer-toolbar=""
      >
        <FolderBar
          crumbs={listing.crumbs}
          current={displayPath(listing)}
          refusal={pathRefusal}
          up={up}
          onOpen={open}
          reading={loading}
          onGo={go}
          onTypedChange={onTypedChange}
          onRestore={changedMind}
        />
        <div className="flex min-h-[40px] items-center gap-xs [@container(min-width:640px)]:min-h-0 [@container(min-width:640px)]:h-[max(36px,var(--target-floor,0px))]">
          <Button
            type="button"
            className="order-first !h-[max(36px,var(--target-floor,0px))] !min-h-0 shrink-0 [@container(min-width:640px)]:order-last"
            icon={<FolderPlus size={14} aria-hidden="true" />}
            onClick={() => setCreating(true)}
            aria-haspopup="dialog"
          >
            New folder
          </Button>
          <div className="ms-auto flex items-center gap-xs [@container(min-width:640px)]:ms-0">
            <ToolToggle
              on={showHidden}
              icon={showHidden ? Eye : EyeOff}
              label="Hidden folders"
              title={showHidden ? 'Hide hidden folders' : 'Show hidden folders'}
              data-explorer-hidden-toggle=""
              onPress={() => onShowHiddenChange(!showHidden)}
            />
            <ToolToggle
              on={false}
              icon={view === 'card' ? List : LayoutGrid}
              label={view === 'card' ? 'Show as list' : 'Show as a grid'}
              title={view === 'card' ? 'Show as list' : 'Show as a grid'}
              data-explorer-view-choice={view === 'card' ? 'list' : 'card'}
              onPress={() => onViewChange(view === 'card' ? 'list' : 'card')}
            />
          </div>
        </div>
      </div>

      {up === null && (
        <p className="m-0 text-meta text-faint" data-explorer-fence="">
          {home === '/' ? (
            'This is the top of this computer: no folder is above it.'
          ) : (
            <>
              Outside <span className="mono break-all text-muted">{home}</span> a device needs the right to change files
              here.
            </>
          )}
        </p>
      )}

      {listing.broad === true && props.warnBroad !== false && warnedPath === listing.path && (
        <p
          className="m-0 flex items-start gap-xs text-meta leading-base text-warn"
          ref={broadRef}
          role="alert"
          data-explorer-broad=""
        >
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          <span>{BROAD_ROOT_WARNING}</span>
        </p>
      )}

      <NewFolderDialog
        open={creating}
        parent={displayPath(listing)}
        onClose={() => setCreating(false)}
        onMake={props.onMakeFolder}
      />

      {error !== null && (
        <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert">
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          Could not refresh this folder: {error}
        </p>
      )}

      <span id={headingId} className="sr-only">
        Folders in {listing.crumbs[listing.crumbs.length - 1]?.name ?? listing.path}
      </span>
      {folders.length === 0 ? (
        <p
          className="m-0 rounded-control border border-border-soft bg-surface-2 p-panel text-meta text-faint"
          data-explorer-empty=""
        >
          {listing.entries.length === 0 ? 'This folder is empty.' : 'No folders in here.'}
        </p>
      ) : (
        <ExplorerEntries
          ref={listRef}
          entries={folders}
          view={view}
          highlightedName={highlightedName}
          idFor={idFor}
          labelledBy={headingId}
          onKeyDown={onKeyDown}
          onOpen={entry => {
            // The tapped row keeps its pressed ground until its list is there (the highlight is dropped when another folder opens).
            setHighlight({ path: listing.path, name: entry.name });
            open(childPath(listing, entry));
          }}
        />
      )}
      {truncated !== null && (
        <p className="m-0 text-meta text-warn" role="status" data-explorer-truncated="">
          {truncated}
        </p>
      )}

      {onChoose !== undefined && (
        // The foot has the sheet's own ground over the whole width (the host's panel padding is bled over), so a row never
        // shows under or beside the button; the last row scrolls free above it. A sticky box stops at its scroller's padding
        // edge, so a host whose scroller has bottom padding (the window) names it in --explorer-foot-room and the foot is pinned
        // that far lower (flush with the window's foot); a host may also bleed less at the sides (--explorer-foot-bleed) to keep
        // the window's drawn side lines clear. A host with neither (the phone's sheet) is as it was.
        <div
          className="sticky bottom-[calc(var(--explorer-foot-room,0px)*-1)] z-10 -mx-[var(--explorer-foot-bleed,var(--pad-panel,0px))] -mb-[var(--pad-panel,0px)] flex bg-surface px-[var(--explorer-foot-bleed,var(--pad-panel,0px))] pb-[var(--pad-panel,0px)] pt-2"
          data-explorer-foot=""
        >
          <Button
            type="button"
            variant="primary"
            className="min-h-[44px] max-sm:w-full"
            busy={showWait}
            aria-label={`${props.chooseLabel ?? 'Use this folder'}, ${listing.crumbs[listing.crumbs.length - 1]?.name ?? listing.path}`}
            onClick={() => {
              void commit().then(answer => {
                if (answer.ok) onChoose(answer.path);
              });
            }}
          >
            {props.chooseLabel ?? 'Use this folder'}
          </Button>
        </div>
      )}
    </div>
  );
}

interface ToolToggleProps {
  readonly on: boolean;
  readonly icon: typeof Eye;
  /** The screen-reader name; the `title` is the tooltip. */
  readonly label: string;
  readonly title: string;
  readonly onPress: () => void;
  readonly 'data-explorer-hidden-toggle'?: string;
  readonly 'data-explorer-view-choice'?: string;
}

/** A small icon button of the tool row: a title, a name for a screen reader, and on / off clearly to see. */
function ToolToggle({ on, icon: Icon, label, title, onPress, ...marks }: ToolToggleProps) {
  const pressable = 'data-explorer-hidden-toggle' in marks;
  return (
    <button
      type="button"
      className={cn(
        `inline-flex aspect-square ${BAR_HEIGHT} items-center justify-center rounded-control border focus-visible:ring-2 focus-visible:ring-focus`,
        on ? 'border-accent bg-accent-soft text-accent' : 'border-border text-muted hover:border-accent hover:text-fg',
      )}
      aria-label={label}
      aria-pressed={pressable ? on : undefined}
      title={title}
      onClick={onPress}
      {...marks}
    >
      <Icon size={16} aria-hidden="true" />
    </button>
  );
}
