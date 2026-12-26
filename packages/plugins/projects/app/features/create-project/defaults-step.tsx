/** STEP 5: DEFAULTS. The runtime, the machine's permission line and the worktrees. Next saves the runtime (once, and only when it changed). */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { useHeldLoading } from '@ferretry/app/ui';
import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { saveDefaultRuntime } from '../../lib/settings-api.ts';
import { nextLine } from './create-project-model.ts';
import { DefaultsSection, type DefaultsSectionProps } from '../project-setup/sections/defaults-section.tsx';

export interface DefaultsStepProps {
  readonly client: ProjectsClient;
  readonly project: DefaultsSectionProps['project'] & Pick<ProjectInfo, 'id'>;
  readonly daemon?: string;
  readonly progress: StepProgressProps;
  /** The runtime picked, `''` for the machine's default. */
  readonly runtime: string;
  readonly onRuntimeChange: (runtime: string) => void;
  /** The name the picked choice shows: the page after this one says the same. */
  readonly onRuntimeName?: (name: string) => void;
  /** The runtime the project's file names right now (what the step opened with). */
  readonly saved: string;
  readonly onLoaded: (saved: string) => void;
  readonly onAdopted: (count: number) => void;
  readonly onNext: () => void;
}

export function DefaultsStep({
  client,
  project,
  daemon,
  progress,
  runtime,
  onRuntimeChange,
  onRuntimeName,
  saved,
  onLoaded,
  onAdopted,
  onNext,
}: DefaultsStepProps) {
  const [saving, setSaving] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  // The label says "Saving…" only once the wait is long enough to show (the same hold as every other wait).
  const shown = useHeldLoading(saving);
  const next = (): void => {
    if (runtime === saved) {
      onNext();
      return;
    }
    setSaving(true);
    setRefused(null);
    saveDefaultRuntime(client, project.id, runtime).then(
      () => {
        onLoaded(runtime);
        onNext();
      },
      (cause: unknown) => {
        setSaving(false);
        setRefused(reasonOf(cause));
      },
    );
  };
  return (
    <StepPageFrame
      title="Defaults for ferrets here"
      line={nextLine('defaults', 'folder')}
      progress={progress}
      next={{ label: shown ? 'Saving…' : 'Next', busy: saving, disabled: adopting, onClick: next }}
      note={
        refused === null ? undefined : (
          <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert" data-defaults-save-error="">
            <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
            {refused}
          </p>
        )
      }
    >
      <div data-create-step="defaults">
        <DefaultsSection
          client={client}
          project={project}
          {...(daemon === undefined ? {} : { daemon })}
          value={runtime}
          onChange={onRuntimeChange}
          {...(onRuntimeName === undefined ? {} : { onChosenName: onRuntimeName })}
          onLoaded={onLoaded}
          onAdopted={onAdopted}
          onBusy={setAdopting}
        />
      </div>
    </StepPageFrame>
  );
}
