/**
 * THE ARCHIVE BODY (settings only): hides the project, or puts it back. Archiving never deletes anything, so the ask is one
 * sentence and one button; the one real choice is whether to clean up worktrees whose pull requests merged first, offered only
 * when Tidy found some (it is the Tidy plugin's act, on exactly the rows Tidy listed). An archived project shows its date and one
 * button to put it back.
 */
import { Button, useHeldLoading } from '@ferretry/app/ui';
import { Archive, ArchiveRestore, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { SaveState } from '../project-setup/section-panel.tsx';
import type { CleanableWorktree } from './archive-api.ts';
import { ARCHIVE_LINE, cleanupLine, runningLine } from './archive-model.ts';

export interface ArchiveSectionProps {
  readonly name: string;
  readonly archivedAt: string | undefined;
  readonly state: SaveState;
  /** Reads the worktrees whose pull requests merged. Asked when the person opens the ask, never before. */
  readonly loadCleanable: () => Promise<readonly CleanableWorktree[]>;
  /** How many ferrets are still running in the project. Asked with the cleanup, when the person opens the ask. */
  readonly loadRunning: () => Promise<number>;
  /** Archive, cleaning these worktrees first (none when the person left the box empty). */
  readonly onArchive: (clean: readonly CleanableWorktree[]) => void;
  readonly onUnarchive: () => void;
}

export function ArchiveSection({
  name,
  archivedAt,
  state,
  loadCleanable,
  loadRunning,
  onArchive,
  onUnarchive,
}: ArchiveSectionProps) {
  const [asking, setAsking] = useState(false);
  const [cleanable, setCleanable] = useState<readonly CleanableWorktree[] | null>(null);
  const [running, setRunning] = useState<number | null>(null);
  const [clean, setClean] = useState(true);
  const saving = state.phase === 'saving';
  const shown = useHeldLoading(saving);

  useEffect(() => {
    if (!asking) return;
    let alive = true;
    setCleanable(null);
    setRunning(null);
    void loadCleanable().then(rows => {
      if (alive) setCleanable(rows);
    });
    void loadRunning().then(count => {
      if (alive) setRunning(count);
    });
    return () => {
      alive = false;
    };
  }, [asking, loadCleanable, loadRunning]);

  if (archivedAt !== undefined)
    return (
      <div className="grid min-w-0 gap-sm" data-settings-archive="archived">
        <p className="m-0 text-ui text-muted">
          {name} is archived. It is hidden from the main list, its board is read-only and no new ferret starts in it.
        </p>
        <Button
          variant="primary"
          className="min-h-control justify-self-start"
          busy={saving}
          onClick={onUnarchive}
          data-unarchive=""
        >
          <ArchiveRestore size={14} aria-hidden="true" />
          {shown ? 'Unarchiving…' : 'Unarchive project'}
        </Button>
        {state.phase === 'failed' ? <Refusal message={state.message} /> : null}
      </div>
    );

  const rows = cleanable ?? [];
  return (
    <div className="grid min-w-0 gap-sm" data-settings-archive="active">
      <p className="m-0 text-ui text-muted">{ARCHIVE_LINE}</p>
      {asking ? (
        <div className="grid min-w-0 gap-sm" data-archive-panel="">
          {running === null ? (
            <p className="m-0 text-ui text-muted" role="status" data-archive-count-pending="">
              Checking running ferrets…
            </p>
          ) : running > 0 ? (
            <p className="m-0 flex items-start gap-xs text-ui text-warn" role="status" data-archive-running="">
              <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
              {runningLine(running)}
            </p>
          ) : null}
          {rows.length > 0 ? (
            <label className="flex items-start gap-xs text-ui" data-archive-cleanup="">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-accent"
                checked={clean}
                disabled={saving}
                onChange={event => setClean(event.target.checked)}
                data-archive-clean=""
              />
              <span>{cleanupLine(rows.length)}</span>
            </label>
          ) : null}
          <div className="flex flex-wrap items-center gap-sm">
            <Button
              variant="primary"
              className="min-h-control"
              busy={saving}
              disabled={cleanable === null || running === null}
              onClick={() => onArchive(clean ? rows : [])}
              data-archive-confirm=""
            >
              <Archive size={14} aria-hidden="true" />
              {shown ? 'Archiving…' : `Archive ${name}`}
            </Button>
            <Button
              variant="quiet"
              className="min-h-control"
              disabled={saving}
              onClick={() => setAsking(false)}
              data-archive-cancel=""
            >
              Not now
            </Button>
          </div>
        </div>
      ) : (
        <Button
          variant="outline"
          className="min-h-control justify-self-start"
          onClick={() => {
            setRunning(null);
            setCleanable(null);
            setAsking(true);
          }}
          data-archive-ask=""
        >
          <Archive size={14} aria-hidden="true" />
          Archive project…
        </Button>
      )}
      {state.phase === 'failed' ? <Refusal message={state.message} /> : null}
    </div>
  );
}

function Refusal({ message }: { readonly message: string }) {
  return (
    <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert" data-archive-error="">
      <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
      This daemon refused it: {message}
    </p>
  );
}
