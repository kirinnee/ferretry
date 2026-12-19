/** A CLONE IN PROGRESS: git's own phase and percent, how long it has run, and that leaving does not stop it. Never an estimate. */
import { cloneFolderName, type ProjectJob } from '../../../contract/index.ts';
import { useWaited } from '../project-setup/step-wait.tsx';
import { clonePhaseWords, STILL_WORKING, waitNotice } from '../project-setup/wait-rules.ts';

export function CloneProgress({ url, job }: { readonly url: string; readonly job: ProjectJob | undefined }) {
  const notice = waitNotice(useWaited(true));
  const percent = job?.percent;
  return (
    <div className="grid gap-xs" data-create-clone={job?.phase ?? 'starting'} role="status" aria-live="polite">
      <p className="m-0 text-ui font-semibold text-fg">Cloning {cloneFolderName(url) ?? 'the repository'}</p>
      {percent === undefined ? null : (
        <div
          className="h-1.5 w-full max-w-md overflow-hidden rounded-full bg-surface-2"
          role="progressbar"
          aria-label="Clone progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
        </div>
      )}
      <p className="m-0 text-meta text-muted" data-create-clone-phase="">
        {clonePhaseWords(job?.phase ?? 'connecting')}
        {percent === undefined ? '…' : ` ${percent}%`}
        {notice.seconds === undefined ? '' : ` · ${notice.seconds} s`}
      </p>
      {notice.stillWorking ? <p className="m-0 text-meta text-muted">{STILL_WORKING}</p> : null}
      <p className="m-0 text-meta text-muted">You can leave this screen. The clone keeps going.</p>
    </div>
  );
}
