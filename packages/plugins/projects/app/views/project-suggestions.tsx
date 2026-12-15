/**
 * SUGGESTED PROJECTS: ONE LIST, ONE TAP, NEVER AUTOMATIC.
 *
 * Folders that hold repositories (found by the daemon) and folders ferrets were started in, in one list. Each row has two
 * buttons: "Make a project" (a person's `confirmed-discovery`, the same deliberate write as adding a folder by hand) and
 * "Not now" (remembered by the daemon). There is deliberately no "make all": a bulk action is an automatic scan with a
 * human-shaped delay in front of it. Plain folders keep working; nothing here is needed to start a ferret.
 *
 * IT DOES NOT DECIDE WHAT IS SUGGESTED. `suggestedRows` merges the daemon's list with the ferret list and this renders that
 * list; the daemon alone decides what a repository, a folder of repositories or a project is.
 *
 * NULL IS NOT EMPTY. `rows === null` means nothing was read, which is said as such, never drawn as "nothing to suggest".
 */

import { Spinner } from '@ferretry/app/ui';
import { Check, RefreshCw, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import type { SuggestionStopReason } from '../../contract/index.ts';
import { relativeTime } from '../lib/folders.ts';
import { type ProjectRegistrationStatus, registrationPendingFor } from '../lib/registration-model.ts';
import { type SuggestedRow, suggestionLine } from '../lib/suggestions-model.ts';

/** How many rows show before "Show all": enough to act on, few enough to read. */
export const SUGGESTIONS_SHOWN = 5;

interface ProjectSuggestionsProps {
  /** `null` = nothing was read, so nothing is known. */
  readonly rows: readonly SuggestedRow[] | null;
  /** Why nothing could be read, when that is what happened. */
  readonly unreadReason: string | null;
  readonly status: ProjectRegistrationStatus | null;
  /** The daemon is looking through the home folder now. */
  readonly scanning: boolean;
  /** The last look did not see everything, and why. */
  readonly stoppedBy: SuggestionStopReason | undefined;
  readonly onConfirm: (path: string) => void;
  readonly onNotNow: (path: string) => void;
  readonly onLookAgain: () => void;
  /** Passed in rather than read, so a row's age is a fact of the render. */
  readonly now: number;
}

const HEADING_ID = 'project-suggestions-heading';

const STOPPED: Readonly<Record<SuggestionStopReason, string>> = {
  folders: 'It stopped early: your home has more folders than it looks through. Some may be missing.',
  time: 'It stopped early to stay quick. Some folders may be missing. Look again to try once more.',
  names: 'A folder has more names than it looks through, so some repos in it may be missing.',
  suggestions: 'There are more folders than fit here. Make some projects, or say “Not now”, to see the rest.',
};

export function ProjectSuggestions({
  rows,
  unreadReason,
  status,
  scanning,
  stoppedBy,
  onConfirm,
  onNotNow,
  onLookAgain,
  now,
}: ProjectSuggestionsProps) {
  const [all, setAll] = useState(false);
  const busy = status?.phase === 'submitting';
  const refusal = status?.phase === 'refused' && status.request.kind === 'confirmed-discovery' ? status.message : null;

  const refused =
    refusal === null ? null : (
      <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert">
        <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
        <span>This daemon refused to make a project: {refusal}</span>
      </p>
    );

  if (rows === null)
    return (
      <section className="grid gap-sm" aria-labelledby={HEADING_ID} data-project-suggestions-state="unread">
        <h2 className="sr-only" id={HEADING_ID}>
          Suggested projects
        </h2>
        {refused}
        <p className="m-0 text-meta leading-base text-faint">
          {unreadReason === null
            ? 'Ferretry has not read the suggested folders yet, so it cannot say which folders could be projects.'
            : `Ferretry could not read the suggested folders (${unreadReason}), so it cannot say which folders could be projects.`}
        </p>
      </section>
    );

  // Nothing found is still said, with the way to look again and why the look stopped early: a repository cloned after the
  // last look (or one a limit hid) must always be findable from here.
  if (rows.length === 0 && !scanning)
    return (
      <section
        className="grid gap-sm"
        aria-labelledby={HEADING_ID}
        data-project-suggestions=""
        data-project-suggestions-state="empty"
      >
        <div className="flex flex-wrap items-center justify-between gap-sm">
          <div className="grid min-w-0 gap-0.5">
            <h2 className="m-0 text-ui font-semibold text-fg" id={HEADING_ID}>
              Suggested
            </h2>
            <p className="m-0 text-meta leading-base text-muted">No folders to suggest right now.</p>
          </div>
          <button
            type="button"
            className="kt-btn kt-btn--sm shrink-0"
            onClick={onLookAgain}
            aria-label="Look for folders again"
          >
            <RefreshCw size={14} aria-hidden="true" />
            Look again
          </button>
        </div>
        {refused}
        {stoppedBy !== undefined && (
          <p className="m-0 text-meta leading-base text-faint" data-project-suggestions-stopped={stoppedBy}>
            {STOPPED[stoppedBy]}
          </p>
        )}
      </section>
    );

  const shown = all ? rows : rows.slice(0, SUGGESTIONS_SHOWN);
  return (
    <section className="grid gap-sm" aria-labelledby={HEADING_ID} data-project-suggestions="">
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <div className="grid min-w-0 gap-0.5">
          <h2 className="m-0 text-ui font-semibold text-fg" id={HEADING_ID}>
            Suggested{rows.length > 0 ? ` (${rows.length})` : ''}
          </h2>
          <p className="m-0 text-meta leading-base text-muted">
            {rows.length === 0
              ? 'Looking for folders that hold repos…'
              : 'Folders that hold repos. One tap makes one a project. Nothing is added on its own.'}
          </p>
        </div>
        <button
          type="button"
          className="kt-btn kt-btn--sm shrink-0"
          disabled={scanning}
          onClick={onLookAgain}
          aria-label="Look for folders again"
        >
          {scanning ? <Spinner size={14} wait /> : <RefreshCw size={14} aria-hidden="true" />}
          {scanning ? 'Looking…' : 'Look again'}
        </button>
      </div>
      {refused}
      <ul className="m-0 grid list-none gap-sm p-0">
        {shown.map(row => {
          const pending = registrationPendingFor(status, row.path);
          return (
            <li
              className="flex min-w-0 flex-wrap items-center gap-sm rounded-panel border border-border-soft bg-surface p-panel"
              data-project-suggestion={row.path}
              key={row.path}
            >
              {/* `basis-64`: the name and path wrap the row before they shrink, never to one fragment a line. */}
              <div className="min-w-0 grow basis-64">
                <p className="m-0 text-ui font-medium text-fg">{row.name}</p>
                <p className="mono m-0 break-all text-meta leading-tight text-muted">{row.path}</p>
                <p className="m-0 text-meta leading-base text-faint">
                  {suggestionLine(row)}
                  {row.ferretsRan
                    ? ` · ferrets ran here${row.lastActivity === undefined ? '' : `, last ${relativeTime(row.lastActivity, now)}`}`
                    : ''}
                </p>
              </div>
              <div className="flex max-w-full shrink-0 flex-wrap items-center gap-xs">
                <button
                  type="button"
                  className="kt-btn min-h-control"
                  data-variant="primary"
                  disabled={busy}
                  onClick={() => onConfirm(row.path)}
                  aria-label={`Make ${row.path} a project`}
                >
                  {pending ? <Spinner size={14} wait /> : <Check size={14} aria-hidden="true" />}
                  {pending ? 'Making…' : 'Make a project'}
                </button>
                <button
                  type="button"
                  className="kt-btn min-h-control"
                  disabled={busy}
                  onClick={() => onNotNow(row.path)}
                  aria-label={`Not now for ${row.path}`}
                >
                  Not now
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {rows.length > SUGGESTIONS_SHOWN && (
        <button type="button" className="kt-btn kt-btn--sm justify-self-start" onClick={() => setAll(value => !value)}>
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
      {stoppedBy !== undefined && (
        <p className="m-0 text-meta leading-base text-faint" data-project-suggestions-stopped={stoppedBy}>
          {STOPPED[stoppedBy]}
        </p>
      )}
    </section>
  );
}
