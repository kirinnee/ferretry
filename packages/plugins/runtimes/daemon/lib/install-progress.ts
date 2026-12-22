/**
 * WHAT A RUNNING TOOL INSTALL IS DOING, as the person can read it (pure: no clock, no IO).
 *
 * The install route answers once, when every tool is done, so a page that only waits can say nothing true in between. This holds the
 * steps the installer really takes, per tool, and a `GET` reads them: waiting its turn, installing (the download or the manager run),
 * checking that the daemon can now find the tool, then done or failed with the installer's own sentence. It holds words and stages, never
 * a path, an output line or a byte count (the installers report none). A finished tool stays readable until the next install names it
 * again, so a page that polled once too late still sees how it ended.
 */
import type { ToolInstallProgress } from '../../contract/index.ts';

type Item = ToolInstallProgress['items'][number];

export type InstallStage = Item['stage'];

export class InstallProgress {
  readonly #items = new Map<string, Item>();
  #running = 0;

  /** A request starts: each named tool waits for its turn, with the one plain line of how it gets here. */
  begin(tools: readonly { readonly harness: string; readonly how: string }[]): void {
    this.#running += 1;
    for (const tool of tools) this.#items.set(tool.harness, { harness: tool.harness, how: tool.how, stage: 'waiting' });
  }

  /** A tool moves to its next step; `sentence` is said for a tool that failed (the installer's own words, never a manager's output). */
  stage(harness: string, stage: InstallStage, sentence?: string, how?: string): void {
    // A tool seen first at this step (the installers that report steps one by one) arrives with its `how`.
    const said = how ?? this.#items.get(harness)?.how;
    if (said === undefined) return;
    this.#items.set(harness, {
      harness,
      how: said,
      stage,
      ...(sentence === undefined || sentence === '' ? {} : { sentence }),
    });
  }

  /** The request is over (it answered or threw): a tool still waiting or installing was cut short and says so. */
  end(): void {
    this.#running = Math.max(0, this.#running - 1);
    if (this.#running > 0) return;
    for (const item of this.#items.values())
      if (item.stage === 'waiting' || item.stage === 'installing' || item.stage === 'checking')
        this.stage(item.harness, 'failed', 'The install stopped before this tool finished.');
  }

  view(): ToolInstallProgress {
    return { running: this.#running > 0, items: [...this.#items.values()] };
  }
}
