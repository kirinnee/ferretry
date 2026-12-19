/**
 * The ONE line a ferret's MCP panel shows when its repository's harness files wait for an approval (docs/repo-trust.md): what is
 * off, and — one tap away — each hook, variable, command and rule IN FULL, what changed since the last approval, and the
 * approve button. Nothing here is a second gate: the daemon refused the start and approves only the digest the person saw.
 */
import { Button, cn, type PlainFailure, plainFailure, useContextRead } from '@ferretry/app/ui';
import { useCallback, useState } from 'react';
import {
  REPO_FILES_CONTENT_BOUNDARY,
  type RepoFileEntry,
  type RepoFilesApproved,
  type RepoFilesRead,
} from '../../contract/index.ts';
import { PlainFailureText } from './server-row.tsx';
import { approveRepoFiles, type McpClient, readRepoFiles } from '../lib/client.ts';
import { changeRefusalSentence } from '../lib/refusal.ts';
import {
  REPO_FILE_KIND_WORD,
  repoFileGroups,
  repoFilesApprovedWords,
  repoFilesApproveLabel,
  repoFilesNeedsYou,
} from '../lib/repo-files-model.ts';

function Entry({ entry }: { readonly entry: RepoFileEntry }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-repo-file-entry={entry.label}>
      <span className="break-words text-meta text-muted">
        {entry.label} · {REPO_FILE_KIND_WORD[entry.kind]}
      </span>
      <code className="block whitespace-pre-wrap break-all font-mono text-2xs text-fg">{entry.text}</code>
    </div>
  );
}

function Changes({ changes }: { readonly changes: NonNullable<RepoFilesRead['changes']> }) {
  return (
    <div className="flex min-w-0 flex-col gap-1" data-repo-files-changes="">
      <p className="m-0 text-meta font-medium text-fg">What changed since you approved</p>
      {changes.added.map(entry => (
        <div key={`a:${entry.file}:${entry.label}`} data-repo-files-added={entry.label}>
          <span className="text-meta text-muted">Added in {entry.file}</span>
          <Entry entry={entry} />
        </div>
      ))}
      {changes.changed.map(entry => (
        <div key={`c:${entry.file}:${entry.label}`} data-repo-files-rewritten={entry.label}>
          <span className="text-meta text-muted">Rewritten in {entry.file}: it now says</span>
          <Entry entry={entry} />
        </div>
      ))}
      {changes.removed.map(entry => (
        <div key={`r:${entry.file}:${entry.label}`} data-repo-files-removed={entry.label}>
          <span className="text-meta text-muted">
            Gone from {entry.file}: {entry.label} · {REPO_FILE_KIND_WORD[entry.kind]}
          </span>
        </div>
      ))}
    </div>
  );
}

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
  const loader = useCallback(
    async (_signal: AbortSignal, press: Parameters<typeof readRepoFiles>[2]) =>
      await readRepoFiles(client, ferretId, press),
    [client, ferretId],
  );
  const { load, refresh } = useContextRead(loader, true);
  const [open, setOpen] = useState(false);
  const [writing, setWriting] = useState(false);
  const [failure, setFailure] = useState<PlainFailure | undefined>(undefined);
  const [done, setDone] = useState<RepoFilesApproved | undefined>(undefined);

  if (done !== undefined)
    return (
      <p className="m-0 text-meta text-muted" role="status" data-repo-files-approved="">
        {repoFilesApprovedWords(done.resumed)}
      </p>
    );
  // Nothing to decide, or not read yet: the panel draws no banner (a failed read is the servers list's to report).
  if (load.kind !== 'ready' || !repoFilesNeedsYou(load.value)) return null;
  const read = load.value;
  const approve = async (): Promise<void> => {
    if (read.digest === undefined) return;
    setWriting(true);
    setFailure(undefined);
    try {
      const approved = await approveRepoFiles(client, ferretId, read.digest);
      setDone(approved);
      onApproved?.(approved);
    } catch (error) {
      setFailure(
        plainFailure(
          error instanceof Error && error.message.trim() !== '' ? error.message : changeRefusalSentence(error),
          machineName,
          'approve these files',
        ),
      );
      refresh();
    } finally {
      setWriting(false);
    }
  };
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
        <div className="flex min-w-0 flex-col gap-sm" data-repo-files-review="">
          {read.changes === undefined ? null : <Changes changes={read.changes} />}
          {repoFileGroups(read.entries).map(group => (
            <div key={group.file} className="flex min-w-0 flex-col gap-1">
              <p className="m-0 break-all font-mono text-meta text-fg">{group.file}</p>
              {group.entries.map(entry => (
                <Entry key={entry.label} entry={entry} />
              ))}
            </div>
          ))}
          {read.warning === undefined ? null : (
            <p className="m-0 text-meta text-muted" data-repo-files-masked="">
              {read.warning}
            </p>
          )}
          <p className="m-0 text-meta text-faint">
            This covers the repository: every branch and worktree, until one of these files changes. A ferret waiting
            for it starts by itself.
          </p>
          <p className="m-0 text-meta text-faint" data-repo-files-boundary="">
            {REPO_FILES_CONTENT_BOUNDARY}
          </p>
          {failure === undefined ? null : <PlainFailureText failure={failure} spot="repo-files" />}
          {canControl && read.digest !== undefined ? (
            <div className="flex flex-wrap gap-xs">
              <Button
                busy={writing}
                busyLabel="Approving…"
                data-repo-files-approve=""
                disabled={writing}
                onClick={() => void approve()}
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
