import { endHasLastWords, lastWordsOf } from '../../../contract/index.ts';
import type { WaitsFor } from './display.ts';
import type { FerretPromptRead, IClock, ISessionApi } from './ports.ts';
import { statusSpendLines } from './spend.ts';
import type { SessionPresenter } from './presenter.ts';

/**
 * How long a helper's question is its lead's before the daemon asks the owner (Conversation's `HELPER_HOLD_MS`; a test of Conversation
 * reads this number from this file and ties them, because a test may not import another package's source).
 */
export const LEAD_HOLD_MS = 300_000;

/**
 * Whom an idle ferret parked on a question waits for, or `undefined` when it is not parked on one. A helper whose lead is live and not
 * stopped waits for its lead for its first five minutes; every other one waits for the owner (and with no clock to count the five
 * minutes by, every one does: the line errs towards the owner).
 */
export function waitsForOf(
  view: { readonly state: string; readonly stateAt: string },
  prompt: FerretPromptRead | undefined,
  lead: { readonly state: string } | undefined,
  now: number | undefined,
): WaitsFor | undefined {
  if (view.state !== 'idle' || prompt?.turnState !== 'needs-input') return undefined;
  const since = Date.parse(prompt.turnStateAt ?? view.stateAt);
  return now !== undefined && lead !== undefined && lead.state !== 'stopped' && now - since < LEAD_HOLD_MS
    ? 'its lead'
    : 'you';
}

/** Shows one ferret in detail: `fy status <id>`. */
export class SessionStatusController {
  constructor(
    private readonly api: ISessionApi,
    private readonly presenter: SessionPresenter,
    private readonly clock?: IClock,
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
    // An idle ferret parked on a question says so, and for whom: `idle` alone reads as "nothing is needed" (the stored prompt is read
    // from the first second, before any line exists; a daemon that cannot say adds nothing).
    const prompt = view.state === 'idle' ? await this.api.prompt?.(view.id) : undefined;
    const lead =
      prompt?.turnState === 'needs-input' && view.parent !== undefined && this.clock !== undefined
        ? await this.api.get(view.parent).catch(() => undefined)
        : undefined;
    this.presenter.view(
      view,
      false,
      screen === undefined ? undefined : lastWordsOf(screen),
      live,
      causes,
      waitsForOf(view, prompt, lead, this.clock?.nowMs()),
    );
    // What it has spent lately, marked as an estimate; a daemon that cannot say adds no line (never a made-up zero).
    const spend = await this.api.spend?.(view.id);
    if (spend !== undefined) this.presenter.lines(statusSpendLines(spend, view.id));
  }
}
