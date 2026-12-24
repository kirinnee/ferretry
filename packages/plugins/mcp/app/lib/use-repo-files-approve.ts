/** The one approval act of the repository files (docs/repo-trust.md), shared by the ferret's panel and the agenda ask: exactly the digest the person saw. */
import { type PlainFailure, plainFailure } from '@ferretry/app/ui';
import { useState } from 'react';
import type { RepoFilesApproved, RepoFilesRead } from '../../contract/index.ts';
import { approveRepoFiles, type McpClient } from './client.ts';
import { changeRefusalSentence } from './refusal.ts';

export function useRepoFilesApprove(options: {
  readonly client: McpClient;
  readonly ferretId: string;
  readonly machineName: string;
  /** Read the files again after a refusal (they may have changed). */
  readonly refresh: () => void | Promise<unknown>;
  readonly onApproved?: ((done: RepoFilesApproved) => void) | undefined;
}) {
  const [writing, setWriting] = useState(false);
  const [failure, setFailure] = useState<PlainFailure | undefined>(undefined);
  const [done, setDone] = useState<RepoFilesApproved | undefined>(undefined);
  const approve = async (read: RepoFilesRead): Promise<void> => {
    if (read.digest === undefined) return;
    setWriting(true);
    setFailure(undefined);
    try {
      const approved = await approveRepoFiles(options.client, options.ferretId, read.digest);
      setDone(approved);
      options.onApproved?.(approved);
    } catch (error) {
      setFailure(
        plainFailure(
          error instanceof Error && error.message.trim() !== '' ? error.message : changeRefusalSentence(error),
          options.machineName,
          'approve these files',
        ),
      );
      void options.refresh();
    } finally {
      setWriting(false);
    }
  };
  return { writing, failure, done, approve };
}
