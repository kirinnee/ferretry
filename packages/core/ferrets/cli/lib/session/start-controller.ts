import type { ISessionApi, SessionEnvironment } from './ports.ts';
import type { SessionPresenter } from './presenter.ts';
import { buildStartRequest, type StartFlags, startWarnings } from './start-request.ts';

/** `start` flags plus how to print the answer. */
export interface StartCommandFlags extends StartFlags {
  /** `--request-id`: the idempotency key; a start retried with the same key answers the ferret it already started. */
  readonly requestId?: string;
  readonly json?: boolean;
}

/** Starts a ferret: `fy start`. */
export class StartSessionController {
  constructor(
    private readonly api: ISessionApi,
    private readonly presenter: SessionPresenter,
    private readonly environment: SessionEnvironment,
    /** The shipped command name, so the follow-up hint names commands that exist. */
    private readonly binaryName: string,
  ) {}

  async execute(flags: StartCommandFlags): Promise<void> {
    const body = buildStartRequest(flags, this.environment);
    for (const warning of startWarnings(flags)) this.presenter.note(warning);
    const started = await this.api.start(body, flags.requestId);
    const view = await this.api.get(started.id);
    this.presenter.view(view, flags.json === true);
    // The daemon started it, but without something it asked for (fast mode): say so on its own line, on stderr like
    // every advisory, so `--json` stdout stays parseable.
    if (started.notice !== undefined) this.presenter.note(started.notice);
    // A launch that outran the request is not a failure: the ferret is recorded and keeps coming up, so say where to
    // watch it rather than implying something broke.
    // A start the machine could not take yet is in line, not slow: say where it stands and how to wait for it or cancel it.
    if (view.state === 'starting' && view.waiting?.condition !== undefined)
      this.presenter.note(
        `queued ${view.name} (${view.id}): ${view.waiting.condition}.\n  ${this.binaryName} wait ${view.id}   returns its result once it has run\n  ${this.binaryName} stop ${view.id}   cancels it; nothing has started`,
      );
    else if (view.state === 'starting')
      this.presenter.note(
        `note: ${view.id} is still starting — watch it with \`${this.binaryName} ps\` or \`${this.binaryName} status ${view.id}\``,
      );
  }
}
