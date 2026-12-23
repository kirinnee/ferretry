/**
 * The ONE line a ferret's MCP panel shows when its repository's harness files wait for an approval (docs/repo-trust.md): what is
 * off, and — one tap away — each hook, variable, command and rule IN FULL, what changed since the last approval, and the
 * approve button. Nothing here is a second gate: the daemon refused the start and approves only the digest the person saw.
 */
import { useRead } from '@ferretry/app';
import { Button, cn } from '@ferretry/app/ui';
import { useState } from 'react';
import type { RepoFilesApproved } from '../../contract/index.ts';
import { PlainFailureText } from './server-row.tsx';
import { type McpClient, readRepoFiles } from '../lib/client.ts';
import { repoFilesApprovedWords, repoFilesApproveLabel, repoFilesNeedsYou } from '../lib/repo-files-model.ts';
import { useRepoFilesApprove } from '../lib/use-repo-files-approve.ts';
import { RepoFilesReview } from './repo-files-review.tsx';

export interface RepoFilesBannerProps {
  readonly client: McpClient;
  readonly ferretId: string;
  /** Whether this connection may approve (the daemon refuses the approval anyway). */
  readonly canControl?: boolean;
  /** The machine's own name, as a failure says it. */
  readonly machineName?: string;
  /** Called after an approval, so the panel reads its servers again. */
  readonly onApproved?: (done: RepoFilesApproved) => void;
}

export function RepoFilesBanner({
  client,
  ferretId,
  canControl = true,
  machineName = 'This machine',
  onApproved,
}: RepoFilesBannerProps) {
  const {
    value: read,
    error: unread,
    refresh,
  } = useRead(call => readRepoFiles(client, ferretId, call), [client, ferretId]);
  const [open, setOpen] = useState(false);
  const { writing, failure, done, approve } = useRepoFilesApprove({
    client,
    ferretId,
    machineName,
    refresh,
    onApproved,
  });

  if (done !== undefined)
    return (
      <p className="m-0 text-meta text-muted" role="status" data-repo-files-approved="">
        {repoFilesApprovedWords(done.resumed)}
      </p>
    );
  // Nothing to decide, or not read yet: the panel draws no banner (a failed read is the servers list's to report).
  if (unread !== undefined || read === undefined || !repoFilesNeedsYou(read)) return null;
  return (
    <section
      className={cn('flex min-w-0 flex-col gap-xs rounded-md border p-sm', 'border-warn-border bg-warn-bg')}
      data-repo-files={read.state}
      aria-label="Repository files waiting for approval"
    >
      <p className="m-0 break-words text-meta text-warn" role="status" data-repo-files-line="">
        {read.line}
      </p>
      {read.state === 'unreadable' ? null : (
        <button
          aria-expanded={open}
          className="fy-mcp-link self-start text-meta"
          data-repo-files-toggle=""
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open
            ? 'Hide what they run'
            : `Review ${read.entries.length} ${read.entries.length === 1 ? 'item' : 'items'}…`}
        </button>
      )}
      {open ? (
        <div className="flex min-w-0 flex-col gap-sm">
          <RepoFilesReview read={read} />
          {failure === undefined ? null : <PlainFailureText failure={failure} spot="repo-files" />}
          {canControl && read.digest !== undefined ? (
            <div className="flex flex-wrap gap-xs">
              <Button
                busy={writing}
                busyLabel="Approving…"
                data-repo-files-approve=""
                disabled={writing}
                onClick={() => void approve(read)}
                size="sm"
                type="button"
                variant="primary"
              >
                {repoFilesApproveLabel(read.entries.length)}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
