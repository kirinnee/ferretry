/**
 * The Files tab — a deliberately ordinary read-only file browser for ONE
 * ferret on ONE paired daemon. Ported from `ui/src/components/FilesTab.tsx`.
 *
 * ONE bar carries the path and the actions. Browsing: tree toggle, breadcrumbs,
 * Reload. Viewing: back, the file's path, and its view actions. The original's
 * standalone breadcrumb rail is gone on purpose — the crumbs ARE the bar's path
 * segment.
 *
 * Reload is the same contract the instance viewer honours: the labelled action
 * re-reads from the ferret’s host, what is already on screen stays there while
 * it runs and if it fails, and one notice says which copy is being read.
 *
 * MULTI-DAEMON. Every read is addressed to the daemon passed in, and the
 * remembered open-file tabs are keyed by (the daemon's client, the ferret id)
 * (`files-tab-model.ts`). Switching the connection therefore cannot show one
 * daemon's directory, file bytes, diff or open-tab list under another's name;
 * while the remembered state is still being swapped in, the pane says it is
 * loading rather than painting the previous daemon's tree.
 */

import { ListTree } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  PanelSlot,
  useFerretWorkspace,
  useOptionalRouter,
  useReportUnsaved,
  useWorkspaceInstanceList,
  useWorkspaceInstances,
} from '@ferretry/app';
import { FILES_SEARCH_SLOT, type FilesSearchSlotProps, isOpenablePath } from '@ferretry/core-ferrets/contract';
import { useLayoutMode } from '@ferretry/app/ui';
import { daemonOfRoute } from '../header/header-paths.ts';
import { DraftOffers } from './file-draft-notice.tsx';
import { draftsFor } from './file-drafts.ts';
import { hasUnsaved } from './file-edit-model.ts';
import { useDiscardAsk } from './file-edit-panel.tsx';
import { useFileInstanceSurface } from './file-instance-surface.tsx';
import { FileTree } from './file-tree.tsx';
import { fsApi, useFsProbe } from './files-api.ts';
import { crumbs } from './files-model.ts';
import { ReloadAction, StaleNotice } from './files-reload.tsx';
import { useFsResource } from './files-resource.ts';
import { type FilesScope, scopeKey } from './scope.ts';
import { markFileOpenHandled } from './open-request.ts';
import type { FsListing } from './wire.ts';
import {
  type CodeReferenceOpenRequest,
  type ColumnCodeReference,
  type FileLineSelection,
  type FileView,
  fileTabLabels,
  filesTreeOpenByDefault,
  type OpenFileTab,
  readFilesTabState,
  selectionFromReference,
  writeFilesTabState,
} from './files-tab-model.ts';
import { BrowseList, Failed, Loading, Note, OpenFileTabs, Unavailable } from './files-views.tsx';

export interface FilesTabProps {
  scope: FilesScope;
  /**
   * The ferret's working directory — the viewer's root, shown as the `root`
   * breadcrumb's title so it is obvious WHICH tree is being read.
   */
  cwd?: string;
  /** Programmatic open request from whichever surface hosts this pane. */
  requestedReference?: CodeReferenceOpenRequest | null;
  onRequestedReferenceHandled?: (sequence: number) => void;
  /**
   * A host that owns a tab strip takes the opens.
   *
   * Handover #35 is one tab per file, and a host that gives every file its own
   * tab must not ALSO have this pane hold a second, competing strip of its own.
   * When this is supplied, the pane is purely the PICKER — the tree, the
   * listing and the breadcrumbs — and every row-open, every code reference and
   * every Markdown file link is handed to the host, which opens the file as its
   * own `file:<path>` tab. The shell's side tab row is such a host: a file is registered as an instance tab
   * (`ferrets.files:<path>`) and the strip below is drawn only when no workspace is there to own the tabs.
   *
   * Without it, the pane keeps its own strip — one tab per file — and draws the
   * file on show through `useFileInstanceSurface` (`file-instance-surface.tsx`).
   */
  onOpenFile?: (path: string, selection?: FileLineSelection) => void;
}

export const FilesTab = ({
  scope,
  cwd,
  requestedReference,
  onRequestedReferenceHandled,
  onOpenFile,
}: FilesTabProps) => {
  const probe = useFsProbe(scope);
  const router = useOptionalRouter();
  const daemon = router === null ? undefined : daemonOfRoute(router.route);
  const layout = useLayoutMode();
  const key = scopeKey(scope);
  const workspaceOwner = useWorkspaceInstances();
  const workspaceActions = useFerretWorkspace();
  const restored: ReturnType<typeof readFilesTabState> =
    (workspaceOwner?.remembered.get(key) as ReturnType<typeof readFilesTabState> | undefined) ??
    (workspaceOwner === null ? readFilesTabState(scope) : { dir: '', tabs: [], activePath: null });
  const [stateKey, setStateKey] = useState(key);
  const [dir, setDir] = useState(restored.dir);
  const [tabs, setTabs] = useState<readonly OpenFileTab[]>(restored.tabs);
  const [activePath, setActivePath] = useState<string | null>(restored.activePath);
  const [treePref, setTreePref] = useState<boolean | undefined>(restored.tree);
  const [treeRefresh, setTreeRefresh] = useState(0);
  const [focusRequest, setFocusRequest] = useState(0);
  const handledReference = useRef<number | null>(null);
  // The newest focus request the open file's surface has acted on: activating an EXISTING tab remounts the surface
  // with the same request number and must not pull focus.
  const focusedRequest = useRef(0);
  const stateMatchesScope = stateKey === key;

  useEffect(() => {
    if (stateMatchesScope) return;
    const next = readFilesTabState(scope);
    setDir(next.dir);
    setTabs(next.tabs);
    setActivePath(next.activePath);
    setTreePref(next.tree);
    setTreeRefresh(0);
    setFocusRequest(0);
    focusedRequest.current = 0;
    handledReference.current = null;
    setStateKey(key);
  }, [key, scope, stateMatchesScope]);

  // Read through a ref so the open callbacks keep stable identities whether or
  // not a host claims the opens — a changing `onOpenFile` must not re-run the
  // reference effect below and re-deliver a reference the pane already handled.
  const hostOpenRef = useRef(onOpenFile);
  hostOpenRef.current = onOpenFile;
  const hostOwnsTabs = onOpenFile !== undefined;

  const repo = probe.changes?.repo ?? false;
  const changes = useMemo(() => probe.changes?.changes ?? [], [probe.changes]);
  const changesTruncated = probe.changes?.truncated ?? false;
  const changeMap = useMemo(() => new Map(changes.map(change => [change.path, change])), [changes]);
  // Remembered state can carry an `activePath` written before a host claimed
  // the opens. A picker must not silently resurrect its own viewer from it, so
  // host ownership decides, not the stored snapshot.
  const active =
    !hostOwnsTabs && stateMatchesScope && activePath ? (tabs.find(tab => tab.path === activePath) ?? null) : null;

  const openFile = useCallback(
    (path: string) => {
      const host = hostOpenRef.current;
      if (host) {
        host(path);
        return;
      }
      setTabs(current =>
        current.some(tab => tab.path === path)
          ? current.map(tab => (tab.path === path ? { path, view: 'normal' } : tab))
          : [...current, { path, view: 'normal' }],
      );
      setActivePath(path);
      workspaceOwner?.select(`ferrets.files:${path}`);
      // Opening from the directory replaces the control that held focus. Ask for
      // the content once; clicking an EXISTING file tab never increments this, so
      // tab switching leaves focus exactly where the reader put it.
      setFocusRequest(request => request + 1);
    },
    [workspaceOwner],
  );

  const openReference = useCallback(
    (reference: ColumnCodeReference) => {
      if (!isOpenablePath(reference.path)) return;
      const selection = selectionFromReference(reference);
      const heading =
        reference.heading === undefined || reference.heading === '' ? undefined : { id: reference.heading };
      const host = hostOpenRef.current;
      if (host) {
        host(reference.path, selection);
        return;
      }
      setTabs(current =>
        current.some(tab => tab.path === reference.path)
          ? current.map(tab =>
              tab.path === reference.path
                ? { ...tab, selection, heading, ...(heading === undefined ? {} : { view: 'normal' as const }) }
                : tab,
            )
          : [...current, { path: reference.path, view: 'normal', selection, heading }],
      );
      setActivePath(reference.path);
      workspaceOwner?.select(`ferrets.files:${reference.path}`);
      setFocusRequest(request => request + 1);
    },
    [workspaceOwner],
  );

  // What was typed and not saved lives beyond this pane (`file-drafts.ts`); the pane only reads it.
  const drafts = useMemo(() => draftsFor(scope), [scope]);
  const draftSnapshot = useSyncExternalStore(drafts.subscribe, drafts.snapshot, drafts.snapshot);
  const discardAsk = useDiscardAsk();
  const unsavedPaths = useMemo(
    () => [...draftSnapshot.drafts].filter(([, state]) => hasUnsaved(state)).map(([path]) => path),
    [draftSnapshot],
  );
  // The app's own guard asks before the navigations that go through it (a link to another page). The ones that do not (the
  // ferret list, the browser's Back) cannot lose the text either: drafts live in page memory (and sealed on the device, `file-drafts.ts`), not in this workspace, and the
  // tabs of unsaved drafts are opened again below when this ferret's files are shown again.
  useReportUnsaved(unsavedPaths.length > 0, true);
  // A file with text nobody saved always has its tab: coming back to this ferret (after another ferret, Back or a remount)
  // opens the tabs of its drafts again, so the text is one press away and the close question still guards it.
  useEffect(() => {
    if (!stateMatchesScope || hostOwnsTabs) return;
    setTabs(current => {
      const missing = unsavedPaths.filter(path => !current.some(tab => tab.path === path));
      return missing.length === 0 ? current : [...current, ...missing.map(path => ({ path, view: 'normal' as const }))];
    });
  }, [hostOwnsTabs, stateMatchesScope, unsavedPaths]);

  // Drafts the device kept (the app was killed, the page reloaded): the machine is asked about each file first and nothing is shown
  // until it answers. Asked again whenever the page comes back or the network does, which is when a locked or offline machine can answer.
  useEffect(() => {
    if (!stateMatchesScope) return;
    void drafts.recover();
    const again = (): void => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') void drafts.recover();
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('online', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('online', again);
    };
  }, [drafts, stateMatchesScope]);

  const closeFile = useCallback(
    (path: string) => {
      const index = tabs.findIndex(tab => tab.path === path);
      if (index < 0) return;
      const remaining = tabs.filter(tab => tab.path !== path);
      setTabs(remaining);
      setActivePath(current =>
        current === path ? (remaining[Math.min(index, remaining.length - 1)]?.path ?? null) : current,
      );
    },
    [tabs],
  );
  /**
   * Closing a file tab: a file with unsaved text asks first (Discard / Keep editing) unless the host's one shared question
   * already did (`asked`), and answers `false` to keep the tab. A close that goes ahead drops the draft with the tab.
   */
  const requestClose = useCallback(
    async (path: string, asked = false): Promise<boolean> => {
      // A save in flight lands whatever is answered: wait for its answer, then ask about what is really unsaved.
      await drafts.whenSettled(path);
      const draft = drafts.get(path);
      if (draft !== undefined && hasUnsaved(draft) && !asked && !(await discardAsk.ask([path]))) return false;
      drafts.drop(path);
      closeFile(path);
      return true;
    },
    [closeFile, discardAsk.ask, drafts],
  );
  const tabLabels = useMemo(() => fileTabLabels(tabs.map(tab => tab.path)), [tabs]);
  const workspace = useWorkspaceInstanceList(
    'ferrets.files',
    tabs.map(tab => ({
      id: tab.path,
      label: tabLabels.get(tab.path) ?? tab.path,
      // Its own mark, not the working spinner: text that is typed and not on disk.
      ...(unsavedPaths.includes(tab.path) ? { status: 'unsaved' as const } : {}),
    })),
    {
      select: setActivePath,
      close: (id, options) => requestClose(id, options?.asked === true),
    },
  );
  const workspaceActive = useSyncExternalStore(
    workspace?.subscribe ?? (() => () => {}),
    workspace?.active ?? (() => ''),
  );
  useEffect(() => {
    if (workspaceActive === 'ferrets.files') setActivePath(null);
  }, [workspaceActive]);

  const setActiveView = useCallback(
    (view: FileView) => {
      if (!activePath) return;
      setTabs(current => current.map(tab => (tab.path === activePath ? { path: tab.path, view } : tab)));
    },
    [activePath],
  );

  // Only the request that settled is forgotten: a newer one asked for meanwhile (same tab or not) stays.
  const settleHeading = useCallback((request: { readonly id: string }) => {
    setTabs(current => current.map(tab => (tab.heading === request ? { ...tab, heading: undefined } : tab)));
  }, []);

  const clearActiveSelection = useCallback(() => {
    if (!activePath) return;
    setTabs(current => current.map(tab => (tab.path === activePath ? { path: tab.path, view: tab.view } : tab)));
  }, [activePath]);

  useEffect(() => {
    if (!stateMatchesScope) return;
    const snapshot = { dir, tabs, activePath, ...(treePref === undefined ? {} : { tree: treePref }) };
    if (workspaceOwner === null) writeFilesTabState(scope, snapshot);
    else workspaceOwner.remembered.set(key, snapshot);
  }, [activePath, dir, key, scope, stateMatchesScope, tabs, treePref, workspaceOwner]);

  useEffect(() => {
    if (!stateMatchesScope || !requestedReference || handledReference.current === requestedReference.sequence) return;
    handledReference.current = requestedReference.sequence;
    openReference(requestedReference.reference);
    markFileOpenHandled(scope, requestedReference.sequence);
    onRequestedReferenceHandled?.(requestedReference.sequence);
  }, [onRequestedReferenceHandled, openReference, requestedReference, scope, stateMatchesScope]);

  // A daemon that cannot serve this surface at all is answered ONCE, above. Nothing below is fetched
  // in that state — a listing request would only earn a second panel contradicting the first.
  const unavailable = probe.state === 'unsupported';

  // Opening a file nulls this key and Back re-arms it, so `refetchOnRearm` is
  // what makes Back a fresh read: an agent creates and deletes files while the
  // reader is inside one, and a browse list served from before they opened it
  // would hide exactly that, silently. The file's own bytes below are the
  // opposite case and keep the default.
  const listing = useFsResource<FsListing>(
    stateMatchesScope && !active && !unavailable ? `list:${key}:${dir}` : null,
    useCallback((signal, press) => fsApi.list(scope, dir, signal, press), [scope, dir]),
    { refetchOnRearm: true },
  );

  const instance = useFileInstanceSurface({
    scope,
    tab: unavailable ? null : active,
    repo,
    probeRefreshing: probe.refreshing,
    onReloadProbe: probe.refresh,
    onBack: () => {
      workspaceActions?.showPanel('files');
      setActivePath(null);
    },
    drafts,
    discardAsk,
    onViewChange: setActiveView,
    onClearSelection: clearActiveSelection,
    onHeadingSettled: settleHeading,
    focusRequest,
    focusedRequest,
  });

  if (!stateMatchesScope)
    return (
      <div className="kt-fs rounded-md border border-border bg-surface">
        <Loading what="ferret files" kind="panel" />
      </div>
    );

  // No bar either: a breadcrumb to a tree that cannot be read, a tree toggle with nothing to toggle
  // and a Reload that re-asks a settled question are three more controls that cannot work.
  if (unavailable)
    return (
      <div className="kt-fs rounded-md border border-border bg-surface">
        <Unavailable detail={probe.error} />
      </div>
    );

  const treeOpen = filesTreeOpenByDefault(treePref, layout);
  const reload = () => {
    probe.refresh();
    listing.reload();
    setTreeRefresh(nonce => nonce + 1);
  };
  // The tree stays mounted (hidden) while a file is open, so expansion and the loaded
  // listings survive a read-then-back round trip. Keyed by the daemon
  // scope so a connection switch rebuilds it rather than reusing one
  // daemon's expanded folders against another's tree.
  const tree = treeOpen ? (
    <FileTree
      key={key}
      scope={scope}
      dir={dir}
      refreshNonce={treeRefresh}
      hidden={!!active}
      onEnter={setDir}
      onOpenFile={openFile}
    />
  ) : null;
  const strip =
    workspace === null && !hostOwnsTabs && tabs.length > 0 ? (
      <OpenFileTabs
        tabs={tabs}
        activePath={activePath}
        onActivate={setActivePath}
        onClose={path => void requestClose(path)}
      />
    ) : null;

  return (
    // `.kt-fs` owns flex:1 + min-height:0 (files.css) — the pane fills what the
    // page gives it and its scroller, not the page, takes the overflow.
    <div className="kt-fs rounded-md border border-border bg-surface">
      {/* The search box is Conversation's, mounted through the slot Ferrets offers; nothing is drawn without it. */}
      {daemon === undefined ? null : (
        <PanelSlot
          daemon={daemon}
          props={{ ferret: scope.ferretId, openFile } satisfies FilesSearchSlotProps}
          slot={FILES_SEARCH_SLOT}
        />
      )}
      {instance === null ? (
        <div className="kt-fs-bar">
          <button
            type="button"
            className="kt-fs-icon-button"
            data-active={treeOpen || undefined}
            aria-pressed={treeOpen}
            onClick={() => setTreePref(!treeOpen)}
            aria-label={treeOpen ? 'Hide the folder tree' : 'Show the folder tree'}
            title={treeOpen ? 'Hide tree' : 'Show tree'}
          >
            <ListTree size={16} aria-hidden="true" />
          </button>
          <nav className="kt-fs-crumbs scroll-thin" aria-label="Folder path">
            {crumbs(dir).map((crumb, index) => (
              <span key={crumb.path || 'root'} className="contents">
                {index > 0 && (
                  <span className="kt-fs-crumb-sep" aria-hidden="true">
                    /
                  </span>
                )}
                <button
                  type="button"
                  className="kt-fs-crumb"
                  aria-current={crumb.path === dir ? 'page' : undefined}
                  onClick={() => setDir(crumb.path)}
                  title={index === 0 ? cwd : crumb.path}
                  aria-label={index === 0 ? `Go to the ferret’s root${cwd ? ` (${cwd})` : ''}` : `Go to ${crumb.path}`}
                >
                  {crumb.label}
                </button>
              </span>
            ))}
          </nav>
          <span className="kt-fs-actions">
            <ReloadAction what="files" busy={listing.refreshing || probe.refreshing} onReload={reload} />
          </span>
        </div>
      ) : (
        // One open file is its own instance (`file-instance-surface.tsx`).
        instance.bar
      )}

      {/* The host's strip is the ONE strip when it owns the opens (#35). */}
      {strip}
      {discardAsk.element}

      {/* Directly above the content it is about, and OUTSIDE the scroller: the
          reading position is part of what a reload preserves. */}
      {instance === null ? (
        <>
          <DraftOffers
            registry={drafts}
            discardAsk={discardAsk}
            onContinue={path => {
              drafts.continueEditing(path);
              openFile(path);
            }}
          />
          <StaleNotice dismissible what={dir || 'the ferret’s root'} status={listing} onRetry={reload} />
        </>
      ) : (
        instance.notice
      )}

      <div className="kt-fs-body">
        {tree}
        <div ref={instance?.paneRef} tabIndex={-1} className="kt-fs-scroll scroll-thin outline-none">
          {instance !== null ? (
            instance.body
          ) : // "Files still browse normally" is a CLAIM, so it is made only where the listing beside it
          // proves it. Stated unconditionally it contradicted the failure panel underneath it, and a
          // reader had no way to tell which of the two to believe.
          listing.data ? (
            <>
              {probe.state === 'error' && (
                <Note tone="warn" role="status">
                  Files still browse normally, but git change markers are unavailable: {probe.error ?? 'unknown error'}.
                </Note>
              )}
              {changesTruncated && (
                <Note tone="warn" role="status">
                  Some change dots may be missing because the daemon capped this repository’s status response.
                </Note>
              )}
              <BrowseList listing={listing.data} dir={dir} changes={changeMap} onEnter={setDir} onOpenFile={openFile} />
            </>
          ) : listing.error ? (
            <Failed what={dir || 'the ferret’s root'} error={listing.error} onRetry={listing.reload} />
          ) : (
            <Loading what={dir || 'the ferret’s root'} kind="panel" />
          )}
        </div>
      </div>
    </div>
  );
};
