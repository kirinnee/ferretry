import { z } from 'zod';
import { queuedSentence } from '../../../contract/start-line-words.ts';
import type { ISessionApi, SessionEnvironment } from './ports.ts';
import type { SessionPresenter } from './presenter.ts';
import { buildStartRequest, type StartFlags, startWarnings } from './start-request.ts';

/** `start` flags plus how to print the answer. */
export interface StartCommandFlags extends StartFlags {
  /** `--request-id`: the idempotency key; a start retried with the same key answers the ferret it already started. */
  readonly requestId?: string;
  /** `--why`: what the owner reads when a ferret asks for a top-level start. */
  readonly why?: string;
  readonly json?: boolean;
}

/** The refusal of a ferret's top-level start carries the code to ask the owner with (docs/bypass.md). */
const AskableSchema = z.looseObject({ code: z.literal('top_level_asks_owner'), bypass: z.string().min(1) });

/** Starts a ferret: `fy start`. */
export class StartSessionController {
  constructor(
    private readonly api: ISessionApi,
    private readonly presenter: SessionPresenter,
    private readonly environment: SessionEnvironment,
    /** The shipped command name, so the follow-up hint names commands that exist. */
    private readonly binaryName: string,
  ) {}

  /**
   * `--auto` says what it would use BEFORE anything starts: one sentence from the daemon, made from the same reading the
   * start chooses from. A daemon that cannot say (older, or Packs off or slow: 3 s) gets one line, and the start goes on,
   * for the start itself still refuses in doubt. With nothing ready it says so and the start goes on to refuse for itself.
   */
  private async showAuto(flags: StartCommandFlags): Promise<void> {
    const ask = this.api.autoPreview?.bind(this.api);
    if (ask === undefined) return;
    const timeout = new Promise<undefined>(resolve => {
      AbortSignal.timeout(3_000).addEventListener('abort', () => resolve(undefined));
    });
    const shown = await Promise.race([
      ask({
        ...(flags.model === undefined ? {} : { model: flags.model }),
        ...(flags.harness === undefined ? {} : { harness: flags.harness }),
        ...(flags.effort === undefined ? {} : { effort: flags.effort }),
      }).catch((): undefined => undefined),
      timeout,
    ]);
    if (shown === undefined || shown.unknown === true || typeof shown.sentence !== 'string') {
      this.presenter.note('Could not show beforehand what auto will use.');
      return;
    }
    // Said, never decided: with nothing ready the start refuses by itself and writes nothing, with its own reason, and a
    // repeat of a start that already runs (the same --request-id) still answers its ferret.
    this.presenter.note(shown.sentence);
  }

  async execute(flags: StartCommandFlags): Promise<void> {
    if (flags.auto === true) await this.showAuto(flags);
    const body = buildStartRequest(flags, this.environment);
    for (const warning of startWarnings(flags)) this.presenter.note(warning);
    const started = await this.api.start(body, flags.requestId).catch(async (error: unknown) => {
      const askable = AskableSchema.safeParse((error as { readonly body?: unknown } | undefined)?.body);
      if (!askable.success || flags.why === undefined || this.api.askOwner === undefined) throw error;
      this.presenter.note(await this.api.askOwner(askable.data.bypass, flags.why));
      return undefined;
    });
    if (started === undefined) return;
    const view = await this.api.get(started.id);
    this.presenter.view(view, flags.json === true);
    // The daemon started it, but without something it asked for (fast mode): say so on its own line, on stderr like
    // every advisory, so `--json` stdout stays parseable.
    if (started.notice !== undefined) this.presenter.note(started.notice);
    // A launch that outran the request is not a failure: the ferret is recorded and keeps coming up, so say where to
    // watch it rather than implying something broke.
    // A start the machine could not take yet is in line, not slow: say where it stands, that it starts by itself and (when it
    // has a lead, which is the one the line tells) that its lead is told, then how to wait for it or cancel it.
    if (view.state === 'starting' && view.waiting?.condition !== undefined)
      this.presenter.note(
        `${queuedSentence(view.name, view.waiting.condition, view.parent !== undefined)}\n  ${this.binaryName} wait ${view.id}   returns its result once it has run\n  ${this.binaryName} stop ${view.id}   cancels it; nothing has started`,
      );
    else if (view.state === 'starting')
      this.presenter.note(
        `note: ${view.id} is still starting — watch it with \`${this.binaryName} ps\` or \`${this.binaryName} status ${view.id}\``,
      );
  }
}
