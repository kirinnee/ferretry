import { RouteLink, Loading } from '@ferretry/app/ui';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { type FerretRow, ferretNames, waitLine } from '../../lib/ferrets.ts';
import { ferretPath } from '../../lib/paths.ts';
import { ProjectWorktrees } from '../worktrees/project-worktrees.tsx';

/** The ferret list as the page reads it: not read yet, failed with nothing to show, stale (a refresh failed), or ready. */
export type FerretsPhase = 'unread' | 'failed' | 'stale' | 'ready';

/**
 * THE FERRETS TAB: who is working in this project, then its branches and worktrees (the checkouts they work in).
 *
 * THREE READINGS OF THE LIST, NEVER TWO: a failure with no rows is a failed first read, a failure WITH rows is a stale
 * list the page deliberately kept. Collapsing either to an empty list is how "unknown" became "no ferret works here".
 */
export function FerretsTab({
  client,
  daemon,
  project,
  phase,
  failure,
  active,
  onNavigate,
  onWorktreesRead,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly phase: FerretsPhase;
  readonly failure: string | null;
  readonly active: readonly FerretRow[];
  readonly onNavigate: (to: string) => void;
  /** Every repository's worktree list has answered (or failed): what stood in front of the rest of the page is done. */
  readonly onWorktreesRead?: () => void;
}) {
  return (
    <>
      <section className="kt-panel grid gap-sm p-panel" aria-label="Active ferrets">
        <h2 className="m-0 text-title font-semibold text-fg">Active ferrets</h2>
        {phase === 'unread' ? (
          <Loading compact kind="panel" label="Loading this daemon’s ferrets…" />
        ) : phase === 'failed' ? (
          <p className="m-0 text-meta text-warn" role="status" data-project-agents="failed">
            Could not read this daemon’s ferrets: {failure ?? 'the read failed'}.
          </p>
        ) : (
          <>
            {/* STALE ROWS STAY ON SCREEN: a transient failure must not read as an empty fleet. */}
            {phase === 'stale' && (
              <p className="m-0 text-meta text-warn" role="status" data-project-agents="stale">
                The ferret list is stale: {failure ?? 'the refresh failed'}.
              </p>
            )}
            {active.length === 0 ? (
              <p className="m-0 text-meta text-faint" data-project-agents="empty">
                No active ferrets are working in this project.
              </p>
            ) : (
              <ul className="m-0 grid list-none gap-xs p-0" data-project-agents="ready">
                {active.map(ferret => (
                  <li
                    className="flex min-w-0 items-center justify-between gap-sm rounded-panel border border-border-strong bg-surface-2 px-panel py-2"
                    key={ferret.id}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-ui font-medium text-fg">{ferretNames(ferret).title}</span>
                      <span className="mono block truncate text-2xs text-muted">
                        {ferretNames(ferret).ferret === null ? '' : `${ferretNames(ferret).ferret} · `}
                        {ferret.harness} · {ferret.state}
                      </span>
                      {waitLine(ferret) !== null && (
                        <span className="block truncate text-meta text-muted" data-project-agent-waits={ferret.id}>
                          {waitLine(ferret)}
                        </span>
                      )}
                    </span>
                    <RouteLink
                      className="kt-btn kt-btn--sm min-h-[44px] shrink-0"
                      to={ferretPath(daemon, ferret.id)}
                      onNavigate={onNavigate}
                    >
                      Open
                    </RouteLink>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
      <section className="kt-panel grid gap-sm p-panel" aria-label="Branches & worktrees">
        <h2 className="m-0 text-title font-semibold text-fg">Branches & worktrees</h2>
        {/* Keyed by project: same-daemon navigation reuses this tree. */}
        <ProjectWorktrees
          key={project.id}
          client={client}
          project={project}
          start={phase !== 'unread'}
          onAllRead={onWorktreesRead}
        />
      </section>
    </>
  );
}
