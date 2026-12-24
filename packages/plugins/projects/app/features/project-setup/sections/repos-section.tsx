/**
 * THE REPOS BODY (wizard step 3, and a setup section later): reads the project's folder for repos and lists them, one row
 * per repo. It writes nothing. The read is injected (`read`), so the screen follows a daemon scan and a test hands a fake;
 * `onState` tells the step around it whether Next may be pressed.
 */
import { TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectRef, ProjectRepo, ProjectReposAnswer } from '../../../../contract/index.ts';
import { reasonOf } from '../../../lib/client.ts';
import { refusedForGood } from '../outside-home.ts';
import { containedNote, repoRows, reposSummary, type ScanProgress, scanLine, truncationNote } from '../repos-model.ts';
import type { OutsideAsk } from '../outside-home.ts';
import { StepWait, type StepWaitProps } from '../step-wait.tsx';
import { RefusedNote } from './refused-note.tsx';

export type ReposState = 'scanning' | 'ready' | 'failed';

export interface ReposSectionProps {
  readonly read: (onProgress: (progress: ScanProgress) => void) => Promise<ProjectReposAnswer>;
  /** Registered projects found inside this folder (`contains` of the registration). */
  readonly contains?: readonly ProjectRef[];
  readonly onState?: (state: ReposState) => void;
  /** Where the project's folder is against the home folder, and the unlock press for a folder outside it. Absent: the old sentence. */
  readonly outside?: OutsideAsk;
  /** Passed to the wait (a test's clock). */
  readonly wait?: Pick<StepWaitProps, 'now' | 'tickMs' | 'gate'>;
}

type Read =
  | { readonly phase: 'scanning'; readonly progress: ScanProgress }
  | { readonly phase: 'ready'; readonly answer: ProjectReposAnswer }
  /** `retry` is false for a refusal of a grant: asking again cannot change it. */
  | { readonly phase: 'failed'; readonly message: string; readonly retry: boolean };

const START: Read = { phase: 'scanning', progress: { foldersChecked: 0, reposFound: 0 } };

export function ReposSection({ read, contains = [], onState, wait, outside }: ReposSectionProps) {
  const [state, setState] = useState<Read>(START);
  // Each read holds a ticket; a newer read (Try again) or leaving the page makes the older one's answer stale.
  const ticket = useRef(0);
  // Whether the last scan came right after an unlock press that had let the folder through (cleared by an answer that is not refused).
  const pressed = useRef(false);
  const unlocked = useCallback(() => {
    pressed.current = true;
  }, []);
  const run = useCallback(() => {
    const mine = ++ticket.current;
    const live = (): boolean => ticket.current === mine;
    setState(START);
    read(progress => live() && setState({ phase: 'scanning', progress })).then(
      answer => {
        if (!live()) return;
        if (answer.truncatedBy !== 'refused') pressed.current = false;
        setState({ phase: 'ready', answer });
      },
      (cause: unknown) =>
        live() && setState({ phase: 'failed', message: reasonOf(cause), retry: !refusedForGood(cause) }),
    );
  }, [read]);
  useEffect(() => {
    run();
    return () => {
      ticket.current += 1;
    };
  }, [run]);
  useEffect(() => {
    onState?.(state.phase);
  }, [state.phase, onState]);

  if (state.phase === 'scanning')
    return (
      <div data-repos="scanning">
        <StepWait active label="Looking for repos…" detail={scanLine(state.progress)} {...wait} />
      </div>
    );
  if (state.phase === 'failed')
    return (
      <div className="grid gap-sm [overflow-wrap:anywhere]" data-repos="failed" role="alert">
        <p className="m-0 flex items-start gap-xs text-meta text-err">
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          Could not look for repos: {state.message}
        </p>
        {state.retry ? (
          <button type="button" className="kt-btn min-h-control justify-self-start" onClick={run}>
            Try again
          </button>
        ) : null}
      </div>
    );
  const { truncatedBy } = state.answer;
  // Repos from elsewhere are listed by their own section, with the controls to add and remove them.
  const repos = state.answer.repos.filter((repo): repo is ProjectRepo => !('extra' in repo));
  const refused = truncatedBy === 'refused';
  const note = refused ? undefined : truncationNote(truncatedBy);
  return (
    <div className="grid min-w-0 gap-sm [overflow-wrap:anywhere]" data-repos="ready">
      {repos.length === 0 ? (
        // Unknown is never none: a refused look says what it did not do, not that the folder holds nothing.
        refused ? null : (
          <p className="m-0 text-ui text-muted">No repos found in this folder.</p>
        )
      ) : (
        <>
          <p className="m-0 text-ui font-semibold text-fg" data-repos-summary="">
            {reposSummary(repos)}
          </p>
          <ul className="m-0 grid list-none gap-xs p-0">
            {repoRows(repos).map(row => (
              <li
                key={row.key}
                className="grid min-w-0 gap-0.5 rounded-control bg-surface-2 px-sm py-xs"
                data-repo-row=""
              >
                <span className="mono break-all text-ui text-fg">{row.address}</span>
                <span className="text-meta text-muted">{row.detail}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {refused ? (
        <RefusedNote
          ask={outside}
          onUnlocked={() => {
            unlocked();
            run();
          }}
          pressedBefore={pressed.current}
          otherwise={truncationNote('refused') ?? ''}
        />
      ) : null}
      {note === undefined ? null : (
        <p className="m-0 text-meta text-warn" data-repos-note="">
          {note}
        </p>
      )}
      {contains.map(each => (
        <p key={each.id} className="m-0 text-meta text-muted" data-repos-contains="">
          {containedNote(each)}
        </p>
      ))}
    </div>
  );
}
