/** STEP 3: REPOS. What is inside the folder, one row per repo. Nothing is written here; Next waits while the scan runs. */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { useState } from 'react';
import type { ProjectRef, ProjectReposAnswer } from '../../../contract/index.ts';
import { nextLine } from './create-project-model.ts';
import { ReposSection, type ReposState } from '../project-setup/sections/repos-section.tsx';
import type { ScanProgress } from '../project-setup/repos-model.ts';

export interface ReposStepProps {
  readonly name: string;
  readonly progress: StepProgressProps;
  /** Must keep its identity: a new function starts a new scan. */
  readonly read: (onProgress: (progress: ScanProgress) => void) => Promise<ProjectReposAnswer>;
  readonly contains?: readonly ProjectRef[];
  readonly onNext: () => void;
}

export function ReposStep({ name, progress, read, contains, onNext }: ReposStepProps) {
  const [state, setState] = useState<ReposState>('scanning');
  return (
    <StepPageFrame
      title={`Repos in ${name}`}
      line={nextLine('repos', 'folder')}
      progress={progress}
      next={{ label: 'Next', disabled: state === 'scanning', onClick: onNext }}
    >
      <div data-create-step="repos">
        <ReposSection read={read} onState={setState} {...(contains === undefined ? {} : { contains })} />
      </div>
    </StepPageFrame>
  );
}
