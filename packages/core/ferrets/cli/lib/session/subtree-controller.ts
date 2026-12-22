import type { SubtreeView } from '../../../contract/index.ts';
import { SessionCommandError } from './errors.ts';
import type { IClock, SessionEnvironment } from './ports.ts';
import type { SessionPresenter } from './presenter.ts';
import type { SpendRead } from './spend.ts';
import { renderSubtreeTable } from './subtree-table.ts';

/**
 * Shows a lead its descendants as one table: `fy status --subtree [<id>]`. It defaults to the calling ferret when the
 * shell knows it; the owner, outside any pane, names one. Lineage is the registry's `parent` links from the daemon registry.
 */
export interface ISessionSubtree {
  subtree(reference: string): Promise<SubtreeView>;
  /** What the subtree has spent lately (Usage's estimate), or `undefined`: the table then has no spend column. */
  spend?(reference: string): Promise<SpendRead | undefined>;
}

export class SessionSubtreeController {
  constructor(
    private readonly api: ISessionSubtree,
    private readonly presenter: SessionPresenter,
    private readonly environment: SessionEnvironment,
    private readonly clock?: IClock,
  ) {}

  async execute(id: string | undefined, flags: { json?: boolean } = {}): Promise<void> {
    const reference = id?.trim() || this.environment.callerSessionId?.trim();
    if (reference === undefined || reference === '')
      throw new SessionCommandError('name the ferret whose descendants to show: status --subtree <id>');
    const view = await this.api.subtree(reference);
    const nowMs = this.clock?.nowMs() ?? Date.parse(view.at);
    const spend = flags.json === true ? undefined : await this.api.spend?.(view.root.id);
    if (flags.json === true) {
      this.presenter.json(view);
      return;
    }
    this.presenter.report(renderSubtreeTable(view, nowMs, spend));
  }
}
