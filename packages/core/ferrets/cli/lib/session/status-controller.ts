import { endHasLastWords, lastWordsOf } from '../../../contract/index.ts';
import type { FerretPromptRead, ISessionApi } from './ports.ts';
import { statusSpendLines } from './spend.ts';
import type { SessionPresenter } from './presenter.ts';

/**
 * Whether an idle ferret is parked on a question: it waits for the owner. No lead can answer a permission or a dialog today (every
 * route that does is a person's), so a helper is no different from any ferret.
 */
export function isParkedOnQuestion(view: { readonly state: string }, prompt: FerretPromptRead | undefined): boolean {
  return view.state === 'idle' && prompt?.turnState === 'needs-input';
}

/** Shows one ferret in detail: `fy status <id>`. */
export class SessionStatusController {
  constructor(
    private readonly api: ISessionApi,
    private readonly presenter: SessionPresenter,
  ) {}

  async execute(id: string, flags: { json?: boolean } = {}): Promise<void> {
    const view = await this.api.get(id);
    if (flags.json === true) return this.presenter.view(view, true);
    // A ferret that ended on its own says what its pane showed last, read through the stored last screen (gated and
    // masked again on this read), never from the record. `--json` is the record as the daemon answers it.
    const screen =
      view.state === 'stopped' && endHasLastWords(view.cause) ? await this.api.lastScreen?.(view.id) : undefined;
    const live = await this.api.live?.(view.id);
    // Who started, stopped and revived it and why: said so that nobody has to guess why a ferret vanished or came back.
    const causes = await this.api.causes?.(view.id);
    // An idle ferret parked on a question says so: `idle` alone reads as "nothing is needed" (the stored prompt is read from the first
    // second, before any line exists; a daemon that cannot say adds nothing).
    const prompt = view.state === 'idle' ? await this.api.prompt?.(view.id) : undefined;
    this.presenter.view(
      view,
      false,
      screen === undefined ? undefined : lastWordsOf(screen),
      live,
      causes,
      isParkedOnQuestion(view, prompt),
    );
    // What it has spent lately, marked as an estimate; a daemon that cannot say adds no line (never a made-up zero).
    const spend = await this.api.spend?.(view.id);
    if (spend !== undefined) this.presenter.lines(statusSpendLines(spend, view.id));
  }
}
