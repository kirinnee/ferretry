/** STEP 5: DEFAULTS. The slot for the project's runtime and worktree choices (B5-19 S10); until then it says what applies. */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { nextLine } from './create-project-model.ts';

export function DefaultsStep({
  progress,
  onNext,
}: {
  readonly progress: StepProgressProps;
  readonly onNext: () => void;
}) {
  return (
    <StepPageFrame
      title="Defaults for ferrets here"
      line={nextLine('defaults', 'folder')}
      progress={progress}
      next={{ label: 'Next', onClick: onNext }}
    >
      <p className="m-0 text-ui text-muted" data-create-step="defaults">
        Ferrets here use this machine's default runtime and permissions. You can change them later.
      </p>
    </StepPageFrame>
  );
}
