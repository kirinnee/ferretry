import type { FerretSettingsChange } from '../../../contract/ferret-settings.ts';
import { SessionCommandError } from '../session/errors.ts';
import type { IFerretSettingsGateway } from './gateway.ts';

/** Options every settings verb accepts. */
export interface FerretSettingsOptions {
  /** Another ferret; defaults to the ferret the command runs inside. */
  readonly ferret?: string;
  /** The receipt as JSON instead of the sentence. */
  readonly json?: boolean;
}

/**
 * `fy ferret model | effort | fast`: change what a ferret runs on, from inside it or for a helper.
 *
 * The daemon decides everything that matters — who may change whose ferret, whether the harness can express it, whether it
 * applies now or after the turn — and says so in the receipt's own sentence; this prints it. A refusal throws the
 * daemon's words and the verb exits non-zero.
 */
export class FerretSettingsController {
  constructor(
    private readonly gateway: IFerretSettingsGateway,
    private readonly out: { success(message: string): void },
    /** The ferret the command runs inside (`FY_SESSION_ID`): the default target. The daemon still decides who may write. */
    private readonly own: string | undefined,
  ) {}

  async model(model: string, effort: string | undefined, options: FerretSettingsOptions): Promise<void> {
    await this.#change({ model, ...(effort === undefined ? {} : { effort }) }, options);
  }

  async effort(level: string, options: FerretSettingsOptions): Promise<void> {
    await this.#change({ effort: level }, options);
  }

  async fast(state: string, options: FerretSettingsOptions): Promise<void> {
    const word = state.trim().toLowerCase();
    if (word !== 'on' && word !== 'off') throw new SessionCommandError(`fast takes "on" or "off", not "${state}"`);
    await this.#change({ fast: word === 'on' }, options);
  }

  async #change(change: FerretSettingsChange, options: FerretSettingsOptions): Promise<void> {
    const ferret = options.ferret ?? this.own;
    if (ferret === undefined || ferret.trim() === '')
      throw new SessionCommandError('run this inside a ferret, or name one with --ferret <id>');
    const receipt = await this.gateway.change(ferret.trim(), change);
    this.out.success(options.json === true ? JSON.stringify(receipt, null, 2) : receipt.summary);
  }
}
