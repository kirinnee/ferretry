/** STEP 2: NAME IT, then register. A refusal is the daemon's own sentence and keeps everything typed. */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { TriangleAlert } from 'lucide-react';
import { useId } from 'react';
import type { ProjectRef, RestoreChoice } from '../../../contract/index.ts';
import { BringBackOffer } from '../archive/bring-back-offer.tsx';
import type { ProjectRegistrationStatus } from '../../lib/registration-model.ts';
import { HomeFolderWarning } from '../../views/home-folder-warning.tsx';
import { CloneProgress } from './clone-progress.tsx';
import {
  type CreateDraft,
  createVerdict,
  defaultProjectName,
  nextLine,
  projectFolder,
} from './create-project-model.ts';

export interface NameStepProps {
  readonly draft: CreateDraft;
  readonly progress: StepProgressProps;
  readonly onDraftChange: (draft: CreateDraft) => void;
  readonly status: ProjectRegistrationStatus | null;
  readonly onBack: () => void;
  /** `confirmHome`: the person chose "Use my home folder anyway" for the folder this request names. */
  readonly onCreate: (confirmHome?: boolean, restore?: RestoreChoice) => void;
  /** The folder is inside a project that already exists: open that one instead. */
  readonly onOpenInstead?: (project: ProjectRef) => void;
}

export function NameStep({ draft, progress, onDraftChange, status, onBack, onCreate, onOpenInstead }: NameStepProps) {
  const nameId = useId();
  const verdict = createVerdict(draft);
  const busy = status?.phase === 'submitting';
  const submit = (): void => {
    if (verdict.request !== null && !busy) onCreate();
  };
  const refusedHome = status?.phase === 'refused' && status.home === true;
  return (
    <StepPageFrame
      title="What is it called?"
      line={nextLine('name', draft.source, projectFolder(draft) ?? undefined)}
      progress={progress}
      back={{ onClick: onBack }}
      next={{
        label: busy
          ? draft.source === 'clone'
            ? 'Cloning…'
            : 'Registering…'
          : draft.source === 'clone'
            ? 'Clone and create'
            : 'Create project',
        disabled: verdict.request === null,
        busy,
        onClick: submit,
      }}
    >
      <form
        className="grid gap-md"
        data-create-step="name"
        onSubmit={event => {
          event.preventDefault();
          submit();
        }}
      >
        <p className="m-0 text-meta text-muted" data-create-chosen="">
          {draft.source === 'clone' ? 'Will be cloned to' : 'Folder'}:{' '}
          <span className="mono break-all text-fg">{projectFolder(draft)}</span>
        </p>
        <label className="grid min-w-0 max-w-md gap-1 text-ui text-muted" htmlFor={nameId}>
          Project name
          <input
            id={nameId}
            className="kt-input min-h-control w-full"
            value={draft.name}
            placeholder={defaultProjectName(draft)}
            autoComplete="off"
            disabled={busy}
            onChange={event => onDraftChange({ ...draft, name: event.target.value })}
          />
        </label>
        {busy && draft.source === 'clone' && (
          <CloneProgress url={draft.url} job={status?.phase === 'submitting' ? status.job : undefined} />
        )}
        {status?.phase === 'refused' && status.inside !== undefined && (
          <div className="grid gap-xs" data-create-inside="" role="alert">
            <p className="m-0 text-meta text-fg">
              This folder is inside {status.inside.name}, which is already a project. No second project is made.
            </p>
            {onOpenInstead === undefined ? null : (
              <button
                type="button"
                className="kt-btn min-h-control justify-self-start"
                data-variant="primary"
                onClick={() => status.inside && onOpenInstead(status.inside)}
              >
                Open {status.inside.name}
              </button>
            )}
          </div>
        )}
        {status?.phase === 'refused' && status.bringBack !== undefined && (
          <BringBackOffer deleted={status.bringBack} busy={busy} onChoose={choice => onCreate(false, choice)} />
        )}
        {refusedHome && <HomeFolderWarning busy={busy} onPickInside={onBack} onUseAnyway={() => onCreate(true)} />}
        {status?.phase === 'refused' &&
          status.inside === undefined &&
          status.bringBack === undefined &&
          !refusedHome && (
            <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert">
              <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
              <span className="grid gap-0.5">
                <span>This daemon refused it: {status.message}</span>
                <span className="text-muted">Your entries are still here — go back or send it again.</span>
              </span>
            </p>
          )}
        {verdict.problem !== null && (
          <p className="m-0 text-meta text-err" data-create-problem="">
            {verdict.problem}
          </p>
        )}
      </form>
    </StepPageFrame>
  );
}
