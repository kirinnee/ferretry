/**
 * On every load of a project page: ask the daemon ONCE whether copies of this project are waiting, running or not copied, so a page that
 * is reloaded (or opened on another device) finds the rows again. The jobs live in the daemon's memory; this asks for them.
 * A quiet read: it never raises a passkey question and any failure is "nothing to show".
 */
import { useEffect, useState } from 'react';
import type { ProjectsClient } from '../../lib/client.ts';
import { readGitAccounts } from '../create-project/accounts-api.ts';
import { type CopyAnswer, readCopyState } from './copy-api.ts';

export interface UnfinishedCopies {
  readonly accountId: string;
  readonly answer: CopyAnswer;
}

const UNFINISHED = new Set(['next', 'copying', 'not-copied', 'incomplete']);
/** After a restart there are no jobs, only the daemon's words about a part folder it found (named, never deleted). */
export const halfCopiedWords = (words: string): boolean =>
  /Half copied in|A part of the copy is left in|cut short|is still linked|can no longer be used|limit for @/u.test(
    words,
  );

export function useUnfinishedCopies(client: ProjectsClient, projectId: string): UnfinishedCopies | null {
  const [found, setFound] = useState<UnfinishedCopies | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const account = (await readGitAccounts(client, false))[0];
        if (account === undefined) return;
        const answer = await readCopyState(client, account.id, projectId);
        if (live && (answer.jobs.some(job => UNFINISHED.has(job.state)) || halfCopiedWords(answer.words)))
          setFound({ accountId: account.id, answer });
      } catch {
        // Nothing to show: the picker and the repositories list stand as they are.
      }
    })();
    return () => {
      live = false;
    };
  }, [client, projectId]);
  return found;
}
