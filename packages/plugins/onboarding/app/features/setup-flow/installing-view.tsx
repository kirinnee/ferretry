/**
 * THE INSTALLING PAGE'S BODY, shared by every place that waits for programs (the coding agents, and the tools page): ONLY the installing.
 * No list of choices, no ticks, no cards. The heading, the one line under it, the ferret and the main button belong to the step frame
 * (`installingWords`, and the page's `say` and `act`); this draws what is between them: the shared rows (`InstallRows` of
 * `@ferretry/app/ui`), one line when somebody else's install runs first, and "What runs", closed, at the end.
 */
import { type InstallRow, InstallRows } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import './installing.css';

export interface InstallingRun {
  readonly label: string;
  /** The installer's own sentence, or the command it runs (today's card text). */
  readonly how: string;
}

export function InstallingView({
  rows,
  runs = [],
  waitsForOther = false,
  onRetry,
  onLeave,
  leaveWords,
}: {
  readonly rows: readonly InstallRow[];
  readonly runs?: readonly InstallingRun[];
  /** Somebody else's install is running: the rows wait, and one line says so. */
  readonly waitsForOther?: boolean;
  readonly onRetry?: (key: string) => void;
  readonly onLeave?: (key: string) => void;
  /** The words of the second button of a failed row (default "Go on without <name>"). */
  readonly leaveWords?: (label: string) => string;
}): ReactNode {
  return (
    <div className="fy-iv" data-installing-view="">
      {waitsForOther ? (
        <p className="fy-iv__other" role="status" data-installing-other="">
          Another install runs first.
        </p>
      ) : null}
      <InstallRows rows={rows} onRetry={onRetry} onLeave={onLeave} leaveWords={leaveWords} />
      {runs.length === 0 ? null : (
        <details className="fy-iv__runs" data-installing-runs="">
          <summary>What runs</summary>
          <ul>
            {runs.map(run => (
              <li key={run.label}>
                <strong>{run.label}</strong> {run.how}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
