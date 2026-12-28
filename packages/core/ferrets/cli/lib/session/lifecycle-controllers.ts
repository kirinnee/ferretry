import { SessionCommandError } from './errors.ts';
import type { ISessionApi } from './ports.ts';
import type { SessionPresenter } from './presenter.ts';

/** Revives a stopped ferret with its conversation intact: `fy resume`. */
export class ResumeSessionController {
  constructor(
    private readonly api: ISessionApi,
    private readonly presenter: SessionPresenter,
    private readonly binaryName: string,
  ) {}

  async execute(id: string, flags: { message?: string; json?: boolean } = {}): Promise<void> {
    const message = flags.message?.trim();
    // A resume of a living ferret changes nothing, so the words would be lost without a sign.
    if (message !== undefined && message !== '' && (await this.api.get(id)).state !== 'stopped')
      throw new SessionCommandError(
        `${id} is still alive, so there is nothing to resume and your words were NOT passed on. Use: ${this.binaryName} send ${id} "<message>"`,
      );
    const resumed = await this.api.resume(id, message === undefined || message === '' ? undefined : message);
    if (resumed.notice !== undefined) this.presenter.note(resumed.notice);
    this.presenter.view(await this.api.get(resumed.id), flags.json === true);
  }
}
