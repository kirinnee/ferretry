/**
 * WHETHER A PROJECT'S FOLDER IS STILL THERE, read for the project page. Three readings, never two: `unknown` (not read yet, or the
 * read failed) says nothing about the folder, so only `missing` ever shows "Folder not found". A read that fails is never
 * taken for a folder that is gone.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectsClient } from '../../lib/client.ts';
import { readFolderStatus } from '../../lib/projects-api.ts';

export type FolderPresence = 'unknown' | 'present' | 'missing';

export function useFolderPresence(
  client: ProjectsClient,
  projectId: string,
  folder: string,
): { readonly presence: FolderPresence; readonly reload: () => void } {
  const [presence, setPresence] = useState<FolderPresence>('unknown');
  // A newer read, a changed folder, or leaving the page makes an older read's answer stale.
  const ticket = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the folder is not read here, but a moved project (a new folder) must be read again
  const read = useCallback(() => {
    const mine = ++ticket.current;
    readFolderStatus(client, projectId).then(
      status => ticket.current === mine && setPresence(status.present ? 'present' : 'missing'),
      () => ticket.current === mine && setPresence('unknown'),
    );
  }, [client, projectId, folder]);
  useEffect(() => {
    read();
    return () => {
      ticket.current += 1;
    };
  }, [read]);
  return { presence, reload: read };
}
