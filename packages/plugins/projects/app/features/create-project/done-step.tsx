/** STEP 6: DONE. What was made, and the two ways on: start a ferret here (folder and runtime filled), or open the project. */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
import type { ProjectInfo } from '../../../contract/index.ts';
import { startFerretHref } from '../../lib/start-href.ts';
import { nextLine } from './create-project-model.ts';
import { AccountLinksView } from './account-links.tsx';
import type { GitAccountsState } from './use-git-accounts.ts';

export interface DoneStepProps {
  readonly project: ProjectInfo;
  readonly accounts: GitAccountsState;
  readonly progress: StepProgressProps;
  /** The daemon the project is on; without it there is no "Start a ferret here". */
  readonly daemon?: string;
  /** The runtime chosen in Defaults, `''` for the machine's default. */
  readonly runtime?: string;
  /** The name the picked runtime was shown by on the Defaults step; the page says this, and sends `runtime`. */
  readonly runtimeName?: string;
  /** How many worktrees were adopted on the Defaults step. */
  readonly adopted?: number;
  readonly projectHref?: (projectId: string) => string;
  readonly onNavigate?: (to: string) => void;
  readonly onClose: () => void;
}

const Line = ({
  label,
  children,
  mark,
}: {
  readonly label: string;
  readonly children: string;
  readonly mark: string;
}) => (
  <div className="grid gap-0.5" {...{ [mark]: '' }}>
    <dt className="text-meta font-semibold uppercase tracking-wide text-muted">{label}</dt>
    <dd className="m-0 min-w-0 break-all text-ui text-fg">{children}</dd>
  </div>
);

export function DoneStep({
  project,
  accounts,
  progress,
  daemon,
  runtime = '',
  runtimeName,
  adopted = 0,
  projectHref,
  onNavigate,
  onClose,
}: DoneStepProps) {
  const href = projectHref?.(project.id);
  const open = (): void => {
    if (href !== undefined) onNavigate?.(href);
    onClose();
  };
  const start = (): void => {
    if (daemon !== undefined) onNavigate?.(startFerretHref(daemon, project.path, runtime));
    onClose();
  };
  const canStart = daemon !== undefined && onNavigate !== undefined;
  return (
    <StepPageFrame
      title={`${project.name} is ready`}
      line={nextLine('done', 'folder')}
      progress={progress}
      next={
        canStart
          ? { label: 'Start a ferret here', onClick: start }
          : { label: href === undefined ? 'Close' : 'Open the project', onClick: open }
      }
      {...(canStart && href !== undefined ? { quiet: { label: 'Open the project', onClick: open } } : {})}
    >
      <div className="grid gap-md" data-create-step="done" data-create-done={project.id}>
        <dl className="m-0 grid gap-sm">
          <Line label="Folder" mark="data-done-folder">
            {project.path}
          </Line>
          <Line label="Runtime" mark="data-done-runtime">
            {runtime === '' ? 'Machine default' : (runtimeName ?? runtime)}
          </Line>
          {adopted === 0 ? null : <Line label="Worktrees" mark="data-done-worktrees">{`${adopted} adopted`}</Line>}
        </dl>
        <div className="grid gap-xs">
          <p className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">GitHub accounts</p>
          <AccountLinksView
            project={project}
            existing={accounts.accounts}
            error={accounts.error}
            onConfirm={accounts.stepUp ? accounts.confirm : undefined}
          />
        </div>
      </div>
    </StepPageFrame>
  );
}
