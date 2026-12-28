/**
 * One open file as an INSTANCE — the `file:<path>` tab's own screen. Ported from `pwa/src/components/file-instance-surface.tsx`.
 *
 * It is everything that belongs to ONE file and nothing that belongs to the tree beside it: the bar (back, the file's
 * path, clear the line highlight, raw, git diff, Reload), the stale/refresh notice and the body (the rendered file, its
 * raw bytes, or its diff). Which files are open, which one is on show and the picker are `FilesTab`'s.
 *
 * Reload is the same contract the browse view honours: what is already on screen stays there while it runs and if it
 * fails, and one notice says which copy is being read. The raw / diff / selection state lives in the TAB
 * (`OpenFileTab`), so switching tabs restores each file exactly as it was left.
 */

import { ArrowLeft, Code2, GitCompareArrows, X } from 'lucide-react';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { formatCodeReference, useViewPlace } from '@ferretry/app';
import { useDiffView, useDocumentVisible, useInputModality } from '@ferretry/app/ui';
import { callFailure } from '../../lib/client.ts';
import { useFerret } from '../../lib/ferret-read.ts';
import type { DraftRegistry } from './file-drafts.ts';
import { editOffer, GRANT_WORDS, updatedWords } from './file-edit-model.ts';
import { type DiscardAsk, EditActions, EditBody, EditButton, FollowNotes, useDraft } from './file-edit-panel.tsx';
import { fsApi } from './files-api.ts';
import { baseName, isMarkdownPath, parseUnifiedDiff, renderableDiffLines } from './files-model.ts';
import { useHeadingLanding } from './heading-landing.ts';
import { ReloadAction, StaleNotice } from './files-reload.tsx';
import { useFsResource } from './files-resource.ts';
import { type FileView, type OpenFileTab, scrollFileLineIntoView } from './files-tab-model.ts';
import { FileDraftOffer } from './file-draft-notice.tsx';
import { FileQuote } from './file-quote.tsx';
import { DrawnBar, DrawnChange } from './drawn-change.tsx';
import { DiffBody, Failed, FileBody, isDrawable, Loading, Note } from './files-views.tsx';
import type { FilesScope } from './scope.ts';
import { FOLLOW_RUNNING_MS, type FollowTimers, followPause, useFollowing, useOnScreen } from './use-follow.ts';
import { scopeKey } from './scope.ts';
import type { FsFile } from './wire.ts';

export interface FileInstanceSurfaceOptions {
  scope: FilesScope;
  /** The tab on show: its path, its view and any line selection a reference asked for. Null reads and draws nothing. */
  tab: OpenFileTab | null;
  /** Whether the folder is a git repository: only then is there a diff to offer. */
  repo: boolean;
  /** The picker's own change probe is re-read by Reload too, so its busy state joins this one's. */
  probeRefreshing: boolean;
  onReloadProbe: () => void;
  onBack: () => void;
  onViewChange: (view: FileView) => void;
  onClearSelection: () => void;
  /** The tab's heading request is over (landed, run out or overtaken): forget it, so it never lands again. */
  onHeadingSettled?: (request: { readonly id: string }) => void;
  /**
   * Bumped by the host when an open should move focus into the content (never on touch, where an unrequested focus
   * summons the keyboard). Switching between EXISTING tabs never bumps it, so focus stays where the reader put it.
   */
  focusRequest: number;
  /** The newest request already acted on: remounting for an EXISTING tab carries the same number and pulls no focus. */
  focusedRequest: { current: number };
  /** What this ferret's files hold unsaved: the editor reads and writes its drafts here, and they outlive this pane. */
  drafts: DraftRegistry;
  /** The question before typed text is thrown away. */
  discardAsk: DiscardAsk;
  /** The clock the "Updated … " line and the asking use: a test hands its own, so nothing waits for real time. */
  follow?: { readonly now?: () => number; readonly timers?: FollowTimers };
}

/**
 * The pieces of the open file's screen. They are returned rather than drawn as one component so the host lays them
 * out in the SAME frame it browses in: the folder tree beside the content stays mounted (hidden) while a file is open,
 * and a component boundary here would remount it and forget which folders were expanded.
 */
export interface FileInstanceParts {
  readonly bar: ReactNode;
  readonly notice: ReactNode;
  readonly body: ReactNode;
  /** The scroller the body sits in: focus and line selection act on it. */
  readonly paneRef: RefObject<HTMLDivElement | null>;
}

export const useFileInstanceSurface = ({
  scope,
  tab,
  repo,
  probeRefreshing,
  onReloadProbe,
  onBack,
  onViewChange,
  onClearSelection,
  onHeadingSettled,
  focusRequest,
  focusedRequest,
  drafts,
  discardAsk,
  follow,
}: FileInstanceSurfaceOptions): FileInstanceParts | null => {
  const key = scopeKey(scope);
  const { touchAffected } = useInputModality();
  const paneRef = useRef<HTMLDivElement>(null);
  const targetLineRef = useRef<HTMLSpanElement>(null);
  const touchAffectedRef = useRef(touchAffected);
  touchAffectedRef.current = touchAffected;

  // `focusRequest` is the ONLY dependency on purpose — raw/diff changes and tab activation update `tab` but must keep
  // focus on the control used.
  const shown = tab !== null;
  useEffect(() => {
    if (!shown || touchAffectedRef.current || focusRequest === 0 || focusedRequest.current === focusRequest) return;
    focusedRequest.current = focusRequest;
    paneRef.current?.focus({ preventScroll: true });
  }, [focusRequest, focusedRequest, shown]);

  const diffActive = tab !== null && tab.view === 'diff' && tab.selection === undefined;
  const rawActive = tab?.view === 'raw';
  const diffPath = tab !== null && diffActive ? tab.path : null;
  const diffGeneration = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.snapshot().generations.get(diffPath ?? '') ?? 0,
  );
  const diff = useFsResource<string>(
    diffPath ? `diff:${key}:${diffPath}:${String(diffGeneration)}` : null,
    useCallback((signal, press) => fsApi.diff(scope, diffPath ?? '', signal, press), [scope, diffPath]),
  );
  const filePath = tab === null || diffActive ? null : tab.path;
  // A save that landed, or a draft that ended, changes what is on disk: the reading view reads the file again instead of showing
  // the text from before.
  const generation = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.snapshot().generations.get(filePath ?? '') ?? 0,
  );
  const file = useFsResource<FsFile>(
    filePath ? `file:${key}:${filePath}:${String(generation)}` : null,
    useCallback((signal, press) => fsApi.file(scope, filePath ?? '', undefined, signal, press), [scope, filePath]),
  );

  // A selection scrolls its line into view ONCE: a change from disk replaces `file.data` every few seconds while a ferret writes, and the
  // reader who scrolled away must not be pulled back to the line they were first sent to.
  const landedOn = useRef<{ readonly path: string; readonly selection: unknown } | null>(null);
  useEffect(() => {
    if (!tab?.selection || !file.data) return;
    if (landedOn.current?.path === tab.path && landedOn.current.selection === tab.selection) return;
    const pane = paneRef.current;
    const target = targetLineRef.current;
    if (!pane || !target) return;
    landedOn.current = { path: tab.path, selection: tab.selection };
    scrollFileLineIntoView(pane, target);
  }, [tab?.path, tab?.selection, file.data]);

  // A link to a heading of a Markdown file lands on it once the document is drawn (`heading-landing.ts`).
  useHeadingLanding({
    paneRef,
    request: tab?.heading,
    ...(onHeadingSettled === undefined ? {} : { onSettled: onHeadingSettled }),
    ready:
      tab !== null &&
      file.data !== null &&
      isMarkdownPath(tab.path) &&
      tab.selection === undefined &&
      !rawActive &&
      !diffActive,
  });

  const drawable = tab !== null && diffActive && isDrawable(tab.path);
  const { drawn } = useDiffView();
  const parsedDiff = useMemo(() => (diff.data === null ? null : parseUnifiedDiff(diff.data)), [diff.data]);
  // A diff that is nothing but plumbing headers has nothing to show — the emptiness test has to agree with what
  // DiffBody actually renders.
  const diffHasBody = useMemo(() => (parsedDiff ? renderableDiffLines(parsedDiff).length > 0 : false), [parsedDiff]);

  const draft = useDraft(drafts, tab?.path ?? '');

  // ---- the open file follows what a ferret writes: asking, not watching (use-follow.ts) ----
  const place = useViewPlace();
  const pageVisible = useDocumentVisible();
  const paneShown = useOnScreen(paneRef, `${filePath ?? ''}:${String(draft !== undefined)}`);
  // Followed: a file being edited, or one read as text that has a version (a binary, a masked or a too large file has none to ask with).
  const followed = filePath !== null && (draft !== undefined || file.data?.version !== undefined);
  const ferret = useFerret(scope.client, followed ? scope.ferretId : undefined);
  const [updated, setUpdated] = useState<{ readonly path: string; readonly at: number } | null>(null);
  const now = follow?.now ?? Date.now;
  // The reading view as it is NOW, for after the question has been out for a while (it was asked with the render's own copy).
  const reading = useRef(file);
  reading.current = file;
  const selectedInPane = (): boolean => {
    const chosen = typeof document === 'undefined' ? null : document.getSelection();
    return chosen !== null && !chosen.isCollapsed && paneRef.current?.contains(chosen.anchorNode) === true;
  };
  const askAbout = async (signal: AbortSignal): Promise<void> => {
    if (filePath === null) return;
    if (drafts.get(filePath) !== undefined) {
      await drafts.follow(filePath, signal);
      return;
    }
    // Not while the person's own Reload is on its way: its answer is the newer one, and an older answer must never land over it.
    const known = file.data?.version;
    if (known === undefined || file.refreshing) return;
    // The reader is selecting text in the pane (or left it selected after a copy): a change would replace it, so do not even ask. Asking
    // and throwing the answer away would bring the whole file every turn.
    if (selectedInPane()) return;
    let answer: Awaited<ReturnType<typeof fsApi.follow>> | undefined;
    for (let attempt = 0; answer === undefined; attempt += 1) {
      try {
        answer = await fsApi.follow(scope, filePath, known, signal);
      } catch (error) {
        const failure = callFailure(error);
        // Not found: a ferret that REWRITES a file can make the read meet no file for an instant, so one answer is not a deletion yet. The
        // question is asked once more at the next working turn, whatever the pace; only a second one in a row says it is gone (today's
        // words, and the old text goes with it). Anything else is a failure, and the asking backs off.
        if (failure?.status === 404 && failure.code !== 'unknown_route' && !signal.aborted) {
          if (attempt === 0) {
            await followPause(FOLLOW_RUNNING_MS, signal, follow?.timers);
            // What the person did while it waited (a Reload, another file, an Edit that began): the asking is for text no longer on screen.
            const shown = reading.current;
            if (signal.aborted || shown.refreshing || shown.data?.path !== filePath || shown.data.version !== known)
              return;
            if (drafts.get(filePath) !== undefined || selectedInPane()) return;
            continue;
          }
          file.drop(error);
          setUpdated(null);
          return;
        }
        throw error;
      }
    }
    if (signal.aborted || 'unchanged' in answer) return;
    // What the person did while the question was out. A Reload, another file, or an Edit that began: the answer is for text that
    // is no longer on screen, and the next question says it again.
    const shown = reading.current;
    if (shown.refreshing || shown.data?.path !== filePath || shown.data.version !== known) return;
    if (drafts.get(filePath) !== undefined) return;
    // The same, after the answer: the selection may have been made while the question was out.
    if (selectedInPane()) return;
    // Changed, or masked now: the new answer replaces the old quietly (the scroller stays where it was).
    file.accept(answer);
    setUpdated({ path: filePath, at: now() });
  };
  useFollowing({
    on:
      followed &&
      pageVisible &&
      paneShown &&
      (place?.online ?? true) &&
      place?.authority('filesystem', 'use').kind !== 'locked',
    running: ferret.read.kind === 'ready' && ferret.read.ferret.state === 'working',
    ask: askAbout,
    timers: follow?.timers,
  });
  const [whyOpen, setWhyOpen] = useState(false);
  // Why Edit did not begin: a draft the device kept for this file has not been checked with the machine yet.
  // Kept with the PATH it was said about, so it never shows on another file; and the Edit press is busy while the machine is asked.
  const [editHeld, setEditHeld] = useState<string | null>(null);
  const [editWait, setEditWait] = useState<string | null>(null);
  // The file on screen now: an Edit press that was waiting on the machine does nothing once the person has gone to another file.
  const shownPath = useRef<string | undefined>(undefined);
  shownPath.current = tab?.path;
  // A device that may read but not change files is told so BEFORE it types, not after: the grant is read the way every other change control reads it.
  const authority = place?.authority('filesystem', 'configure');
  const grantWhy =
    authority?.kind === 'refused' && authority.refusal !== 'undetermined' ? GRANT_WORDS[authority.refusal] : undefined;
  const fileOffer = editOffer(file.data);
  const offer =
    fileOffer.kind === 'edit' && grantWhy !== undefined ? ({ kind: 'read-only', why: grantWhy } as const) : fileOffer;
  const resource = diffActive ? diff : file;
  const reload = () => {
    onReloadProbe();
    resource.reload();
  };

  if (tab === null) return null;
  const title = formatCodeReference({ path: tab.path, ...tab.selection });

  const startEdit = (): void => {
    if (offer.kind !== 'edit') return;
    const { path } = tab;
    const { content, version } = offer;
    if (editWait === path) return;
    setEditHeld(null);
    setEditWait(path);
    // A draft the device kept for this file comes first, and a kept draft the machine has not answered for is asked about again
    // before anything begins: Edit never starts a new draft over text this device holds.
    void drafts.prepareEdit(path).then(
      next => {
        setEditWait(current => (current === path ? null : current));
        if (shownPath.current !== path) return;
        if (next === 'offered') drafts.continueEditing(path);
        else if (next === 'clear') drafts.begin(scope, path, content, version);
        else setEditHeld(path);
      },
      () => {
        setEditWait(current => (current === path ? null : current));
        setEditHeld(path);
      },
    );
  };

  const bar = (
    <div className="kt-fs-bar">
      <button
        type="button"
        className="kt-fs-icon-button"
        onClick={onBack}
        aria-label="Back to the file list"
        title="Back to files"
      >
        <ArrowLeft size={16} aria-hidden="true" />
      </button>
      <span className="kt-fs-title" title={title}>
        <span className="kt-fs-title-path">{title}</span>
      </span>
      <span className="kt-fs-actions">
        {draft !== undefined && <EditActions registry={drafts} path={tab.path} state={draft} discardAsk={discardAsk} />}
        {draft === undefined && !diffActive && offer.kind !== 'none' && (
          <EditButton
            onPress={() => (offer.kind === 'edit' ? startEdit() : setWhyOpen(open => !open))}
            why={offer.kind === 'read-only' ? offer.why : undefined}
            busy={editWait === tab.path}
          />
        )}
        {draft === undefined && tab.selection && (
          <button
            type="button"
            className="kt-fs-icon-button"
            onClick={onClearSelection}
            aria-label={`Clear line selection for ${tab.path}`}
            title={tab.view === 'diff' ? 'Clear highlight and return to diff' : 'Clear line highlight'}
          >
            <X size={16} aria-hidden="true" />
          </button>
        )}
        {draft === undefined && (
          <button
            type="button"
            className="kt-fs-icon-button"
            data-active={rawActive || undefined}
            aria-pressed={rawActive}
            onClick={() => onViewChange(rawActive ? 'normal' : 'raw')}
            aria-label={rawActive ? `Show ${tab.path} normally` : `Show raw bytes for ${tab.path}`}
            title={rawActive ? 'Show normally' : 'Show raw'}
          >
            <Code2 size={17} aria-hidden="true" />
          </button>
        )}
        {draft === undefined && repo && (
          <button
            type="button"
            className="kt-fs-icon-button"
            data-active={diffActive || undefined}
            aria-pressed={diffActive}
            onClick={() => onViewChange(diffActive ? 'normal' : 'diff')}
            aria-label={diffActive ? `Show ${tab.path} normally` : `Show git diff for ${tab.path}`}
            title={diffActive ? 'Show file' : 'Show git diff'}
          >
            <GitCompareArrows size={17} aria-hidden="true" />
          </button>
        )}
        {draft === undefined && (
          <ReloadAction what={tab.path} busy={resource.refreshing || probeRefreshing} onReload={reload} />
        )}
      </span>
    </div>
  );

  // Directly above the content it is about, and OUTSIDE the scroller: the reading position is part of what a reload
  // preserves.
  const notice =
    draft !== undefined ? (
      <FollowNotes registry={drafts} path={tab.path} state={draft} />
    ) : (
      <>
        <FileDraftOffer registry={drafts} path={tab.path} discardAsk={discardAsk} />
        {editHeld === tab.path && (
          <Note tone="warn" role="status">
            A draft kept on this device for this file could not be checked with the machine just now, so Edit did not
            start a new one over it. Try Edit again in a moment.
          </Note>
        )}
        {updated?.path === tab.path && !diffActive && (
          <Note role="status">
            <span data-follow-updated="">{updatedWords(updated.at)}</span>
          </Note>
        )}
        {whyOpen && offer.kind === 'read-only' && <Note role="status">{offer.why}</Note>}
        <StaleNotice
          dismissible
          what={diffActive ? 'the diff' : baseName(tab.path)}
          status={resource}
          onRetry={reload}
        />
      </>
    );

  const body = (
    <FileQuote path={tab.path}>
      {draft !== undefined ? (
        // Keyed by the file: two files in edit must never share one editor (its text is read once, when it mounts).
        <EditBody
          key={tab.path}
          registry={drafts}
          path={tab.path}
          state={draft}
          autoFocus={!touchAffected}
          discardAsk={discardAsk}
        />
      ) : null}
      {/* Retained content is checked FIRST: the reader keeps the bytes and the scroll offset while a reload runs
              or after it fails. */}
      {draft !== undefined ? null : drawable && drawn ? (
        <DrawnChange path={tab.path} revision={diff.revision} scope={scope} />
      ) : diffActive ? (
        // Two answers, not three: a settled successful diff read is never null (`fsApi.diff` resolves a string),
        // so there is no fourth state to describe.
        parsedDiff === null ? (
          diff.error === null ? (
            <Loading what="the diff" kind="panel" />
          ) : (
            <Failed what="the diff" error={diff.error} onRetry={diff.reload} />
          )
        ) : parsedDiff.binary ? (
          <>
            {drawable && <DrawnBar />}
            <Note tone={drawable ? 'plain' : 'warn'} role="status">
              {drawable
                ? 'A picture has no lines to show. Choose Rendered to see it.'
                : 'git reports this pair as binary — there is no textual diff to show.'}
            </Note>
          </>
        ) : diffHasBody ? (
          <>
            <DiffBody parsed={parsedDiff} path={tab.path} />
            {parsedDiff.truncated && (
              <div className="kt-fs-note" role="status">
                Showing the first {parsedDiff.lines.length.toLocaleString()} of {parsedDiff.total.toLocaleString()} diff
                lines.
              </div>
            )}
          </>
        ) : (
          <Note role="status">No textual changes in this file.</Note>
        )
      ) : file.data ? (
        <FileBody
          file={file.data}
          path={tab.path}
          raw={rawActive}
          selection={tab.selection}
          targetLineRef={targetLineRef}
          preview={{ scope, revision: file.revision }}
        />
      ) : file.error ? (
        <Failed what={baseName(tab.path)} error={file.error} onRetry={file.reload} />
      ) : (
        <Loading what={baseName(tab.path)} kind="panel" />
      )}
    </FileQuote>
  );

  return { bar, notice, body, paneRef };
};
