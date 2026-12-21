/**
 * WHETHER A PROJECT'S FOLDER IS STILL THERE, read for the project page. Four readings, never two: `checking` (the read has not
 * answered yet), `failed` (it could not be read) and the two answers, `present` and `missing`. Only `missing` ever shows "Folder
 * not found": a read that fails is never taken for a folder that is gone. And only `present` lets a ferret start there: neither
 * a pending nor a failed read is taken for a folder that is there.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectsClient } from '../../lib/client.ts';
import { readFolderStatus } from '../../lib/projects-api.ts';

export type FolderPresence = 'checking' | 'failed' | 'present' | 'missing';

export function useFolderPresence(
  client: ProjectsClient,
  projectId: string,
  folder: string,
): { readonly presence: FolderPresence; readonly reload: () => void } {
  const [presence, setPresence] = useState<FolderPresence>('checking');
  // A newer read, a changed folder, or leaving the page makes an older read's answer stale.
  const ticket = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the folder is not read here, but a moved project (a new folder) must be read again
  const read = useCallback(() => {
    const mine = ++ticket.current;
    setPresence('checking');
    readFolderStatus(client, projectId).then(
      status => ticket.current === mine && setPresence(status.present ? 'present' : 'missing'),
      () => ticket.current === mine && setPresence('failed'),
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
