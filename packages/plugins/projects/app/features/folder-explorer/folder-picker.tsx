/**
 * THE EXPLORER BOUND TO ONE DAEMON: it reads the listing, makes folders, and remembers the view on this device.
 * Making a folder opens it, so "New folder" then "Use this folder" is two presses.
 */
import { useLayoutMode } from '@ferretry/app/ui';
import { type MutableRefObject, useEffect, useState } from 'react';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { FolderExplorer } from './folder-explorer.tsx';
import { type CommitResult, resolveView } from './explorer-model.ts';
import { explorerViewPreference } from './explorer-view-preference.ts';
import { listFolder, makeFolder } from './folders-api.ts';
import { useFolderListing } from './use-folder-listing.ts';

export interface FolderPickerProps {
  readonly client: ProjectsClient;
  /** Where to open; the home folder when omitted. */
  readonly startAt?: string;
  /** Draws "Use this folder" under the list. Omitted when the caller's own button takes the open folder (`onOpened`). */
  readonly onChoose?: (path: string) => void;
  /** The folder that is open now, whenever it changes: a stepper's Next uses it. */
  readonly onOpened?: (path: string) => void;
  /** Whether a folder read is pending (the listing on screen is then the PREVIOUS folder): a stepper locks Next on it. */
  readonly onBusyChange?: (busy: boolean) => void;
  readonly chooseLabel?: string;
  /** Say it when the open folder is a broad root (the disk, a home); on unless the caller only picks a place to put something. */
  readonly warnBroad?: boolean;
  /**
   * Filled with the press a choosing button makes (see `FolderExplorerProps.commitRef`): a stepper's Next calls it first, so a
   * typed path is opened before the step goes on, and a refused one stops it with its sentence in the bar.
   */
  readonly commitRef?: MutableRefObject<(() => Promise<CommitResult>) | null>;
}

export function FolderPicker({
  client,
  startAt,
  onChoose,
  onOpened,
  onBusyChange,
  chooseLabel,
  warnBroad,
  commitRef,
}: FolderPickerProps) {
  const [path, setPath] = useState<string | undefined>(startAt);
  const [showHidden, setShowHidden] = useState(false);
  const state = useFolderListing(client, path, showHidden);
  const choice = explorerViewPreference.use();
  const phone = useLayoutMode() === 'drawer';
  const openPath = state.listing?.path;
  useEffect(() => {
    if (openPath !== undefined) onOpened?.(openPath);
  }, [openPath, onOpened]);

  // A typed path being read for a press is busy too: a stepper's Next waits for it.
  const [committing, setCommitting] = useState(false);
  const busy = state.loading || committing;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  return (
    <FolderExplorer
      listing={state.listing}
      loading={state.loading}
      error={state.error}
      view={resolveView(choice, phone)}
      onViewChange={explorerViewPreference.write}
      showHidden={showHidden}
      onShowHiddenChange={setShowHidden}
      onOpen={setPath}
      {...(onChoose === undefined ? {} : { onChoose })}
      {...(chooseLabel === undefined ? {} : { chooseLabel })}
      {...(warnBroad === undefined ? {} : { warnBroad })}
      {...(commitRef === undefined ? {} : { commitRef })}
      onCommitBusyChange={setCommitting}
      onResolveTyped={async typed => {
        try {
          // The daemon reads it and decides what may be opened, exactly as for Enter; the page only asks. The explorer opens
          // the folder itself, and only if the answer is still wanted.
          const read = await listFolder(client, typed, showHidden);
          return read.broad === true ? { ok: true, path: read.path, broad: true } : { ok: true, path: read.path };
        } catch (cause) {
          return { ok: false, sentence: reasonOf(cause) };
        }
      }}
      onMakeFolder={async name => {
        if (state.listing === null) return 'The folder list has not been read yet.';
        try {
          const made = await makeFolder(client, state.listing.path, name);
          setPath(made.path);
          return null;
        } catch (cause) {
          return reasonOf(cause);
        }
      }}
    />
  );
}
