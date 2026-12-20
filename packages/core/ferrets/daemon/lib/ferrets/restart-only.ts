import { err, ok, type Result } from '@ferretry/std';
import type {
  FerretId,
  RestartedLaunch,
  RestartOnlyFailure,
  RestartOnlyOptions,
  RunnerHandle,
  StartFailure,
} from '../../../contract/index.ts';
import type { ServiceResumeOptions } from './resume-options.ts';
import type { ConfirmationQueue } from './confirmation-queue.ts';

class RestartRefused extends Error {
  constructor(readonly failure: RestartOnlyFailure) {
    super(failure.reason);
  }
}

/** One conditional replacement: only this attempt's recorded handle can make its answer successful. */
export class RestartAttempt {
  private phase: 'before' | 'stopping' | 'stopped' = 'before';
  private newLaunch: RunnerHandle | undefined;
  constructor(
    readonly ferret: FerretId,
    readonly launch: string,
    private readonly confirm: () => Promise<boolean>,
  ) {}

  moved(): never {
    throw new RestartRefused({
      code: 'restart_launch_moved',
      reason: 'this ferret is no longer in the live launch the restart was for',
    });
  }

  async check(
    serial: ConfirmationQueue,
    after: ((ms: number, fire: () => void) => () => void) | undefined,
    current: () => string | undefined,
  ): Promise<void> {
    if (current() !== this.launch) this.moved();
    if (after === undefined || !(await serial.checked(this.ferret, this.confirm, after)))
      throw new RestartRefused({
        code: 'restart_declined',
        reason: 'the restart was called off when it was checked again',
      });
    if (current() !== this.launch) this.moved();
  }

  stopping(): void {
    this.phase = 'stopping';
  }
  stopped(): void {
    this.phase = 'stopped';
  }
  launched(handle: RunnerHandle | undefined): void {
    if (handle !== undefined && handle !== this.launch) this.newLaunch = handle;
  }

  answer(result?: Result<FerretId, StartFailure>, failure?: unknown): Result<RestartedLaunch, RestartOnlyFailure> {
    if (this.newLaunch !== undefined) return ok({ ferret: this.ferret, launch: this.newLaunch });
    if (this.phase === 'stopped')
      return err({
        code: 'stopped_not_restarted',
        reason: 'the old pane was stopped, but a new launch was not recorded',
      });
    if (this.phase === 'stopping')
      return err({
        code: 'restart_uncertain',
        reason: 'the old pane may have been stopped; the restart outcome could not be confirmed',
      });
    if (failure instanceof RestartRefused) return err(failure.failure);
    if (result !== undefined && !result.ok) return result;
    return err({ code: 'failed', reason: 'the guarded restart could not be completed; no pane was stopped' });
  }
}

export async function restartOnly(
  ferret: FerretId,
  options: RestartOnlyOptions,
  resume: (options: ServiceResumeOptions) => Promise<Result<FerretId, StartFailure>>,
): Promise<Result<RestartedLaunch, RestartOnlyFailure>> {
  if (typeof options.launch !== 'string' || options.launch === '' || typeof options.confirm !== 'function')
    return err({ code: 'restart_declined', reason: 'a restart needs the observed launch and its final confirmation' });
  const { launch, confirm, ...ordinary } = options;
  const attempt = new RestartAttempt(ferret, launch, confirm);
  try {
    return attempt.answer(await resume({ ...ordinary, replaceLiveTerminal: true, restart: attempt }));
  } catch (error) {
    return attempt.answer(undefined, error);
  }
}
