/**
 * ONE "Re-run failed jobs" button on a red GitHub Actions run (the run page and the CI tab). It says sending, then
 * GitHub's answer; it is off while this device is offline (the tap would not be sent) and says so. A red check from another CI
 * gets a line instead of a button, because only GitHub Actions can be run again from here.
 */
import { Button, useHeldLoading } from '@ferretry/app/ui';
import { Check, RotateCw, TriangleAlert } from 'lucide-react';
import type { CiRun } from '../../../contract/wire.ts';
import type { CiScope } from '../ci-run/ci-api.ts';
import type { PullsClient } from '../../lib/client.ts';
import {
  BUTTON_WORDS,
  canRerun,
  OFFLINE_WORDS,
  OTHER_CI_WORDS,
  rerunUnavailable,
  SENDING_WORDS,
  STARTED_WORDS,
  UNKNOWN_WORDS,
} from './rerun-model.ts';
import { shownPhase, useOnline, useRerun } from './use-rerun.ts';

export interface RerunButtonProps {
  readonly client: PullsClient;
  readonly scope: CiScope;
  readonly run: CiRun;
  /** A re-run went out (or may have): look at the run again soon, until the new attempt shows. */
  readonly onSent: () => void;
}

export function RerunButton({ client, scope, run, onSent }: RerunButtonProps) {
  const online = useOnline();
  const { phase: sent, rerun } = useRerun(client, scope, run, { onSent });
  const phase = shownPhase(sent, run);
  const sending = phase.status === 'sending';
  const sendingShown = useHeldLoading(sending);
  if (rerunUnavailable(run))
    return (
      <p className="m-0 text-meta text-muted" data-rerun-unavailable="" title={OTHER_CI_WORDS}>
        {OTHER_CI_WORDS}
      </p>
    );
  // Offered on a red run, and kept while its own answer is on screen (the run turns live a moment after GitHub accepts).
  if (!canRerun(run) && phase.status === 'idle') return null;
  const started = phase.status === 'started';
  const unknown = phase.status === 'unknown';
  return (
    <div className="grid justify-items-start gap-xs" data-rerun="" data-rerun-phase={phase.status}>
      {!started && !unknown && (
        <Button
          size="sm"
          busy={sendingShown}
          busyLabel={SENDING_WORDS}
          icon={<RotateCw size={14} aria-hidden="true" />}
          disabled={sending || !online}
          reason={online ? undefined : OFFLINE_WORDS}
          onClick={() => void rerun()}
          data-rerun-button=""
        >
          {BUTTON_WORDS}
        </Button>
      )}
      {started && (
        <p className="m-0 flex items-start gap-xs text-meta text-ok" role="status" data-rerun-result="started">
          <Check className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          {STARTED_WORDS}
        </p>
      )}
      {unknown && (
        <div className="grid gap-xs" role="status" data-rerun-result="unknown">
          <p className="m-0 flex items-start gap-xs text-meta text-warn">
            <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
            {UNKNOWN_WORDS}
          </p>
          <Button size="sm" className="justify-self-start" onClick={onSent}>
            Check again
          </Button>
        </div>
      )}
      {phase.status === 'failed' && (
        <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert" data-rerun-result="failed">
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          {phase.message}
        </p>
      )}
    </div>
  );
}
