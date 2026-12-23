/**
 * What a repository's harness files would run, IN FULL (docs/repo-trust.md): what changed since the last approval, then every entry
 * grouped by file with what it is in plain words, the masked warning, and what the approval covers. The ferret's MCP panel (after
 * "Review…") and the agenda ask (always open) draw THIS one list, so the two can never say different things.
 */
import { REPO_FILES_CONTENT_BOUNDARY, type RepoFileEntry, type RepoFilesRead } from '../../contract/index.ts';
import { REPO_FILE_KIND_WORD, repoFileEntryWord, repoFileGroups } from '../lib/repo-files-model.ts';

function Entry({ entry }: { readonly entry: RepoFileEntry }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-repo-file-entry={entry.label}>
      <span className="break-words text-meta text-fg">{repoFileEntryWord(entry)}</span>
      <code className="block whitespace-pre-wrap break-all rounded-control border border-border-soft bg-surface-2 p-control-x font-mono text-meta text-fg">
        {entry.text}
      </code>
      <span className="break-all font-mono text-2xs text-faint">{entry.label}</span>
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
            Gone from {entry.file}: {entry.label} · {repoFileEntryWord(entry)}
          </span>
        </div>
      ))}
    </div>
  );
}

export function RepoFilesReview({ read }: { readonly read: RepoFilesRead }) {
  return (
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
        This covers the repository: every branch and worktree, until one of these files changes. A ferret waiting for it
        starts by itself.
      </p>
      <p className="m-0 text-meta text-faint" data-repo-files-boundary="">
        {REPO_FILES_CONTENT_BOUNDARY}
      </p>
    </div>
  );
}
