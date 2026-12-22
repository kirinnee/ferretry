/**
 * A TITLE OR ADDRESS THAT CHANGES WITHOUT A NAVIGATION, SEEN FROM OUTSIDE THE PAGE.
 *
 * Chrome's `Target.targetInfoChanged` fires for a navigation and a `pushState`, but NOT for a script setting `document.title`
 * (measured: no event for a title set 8 s after load, nor for a single-page app's title that follows its address). So the worker also
 * asks the browser, now and then, what every tab is called and where it is: one browser-level `Target.getTargets` call, nothing run
 * in any page, one call at a time, and none while no page is open. A tab whose title or address differs from the last answer is
 * reported, and so is a tab seen for the first time (its title may already have changed since its load said so; one record more).
 */

/** The part of Chrome's target description this reads. */
export interface TargetInfo {
  readonly targetId: string;
  readonly type: string;
  readonly title: string;
  readonly url: string;
}

/** How often the browser is asked while a page is open. */
export const TARGET_POLL_MS = 2_000;

export class TargetWatch {
  #seen = new Map<string, string>();
  #running = false;

  constructor(
    private readonly targets: () => Promise<readonly TargetInfo[]>,
    private readonly changed: (targetId: string) => void,
    private readonly pagesOpen: () => boolean,
  ) {}

  /** One look at every tab, unless one is already running or no page is open. Never throws. */
  async poll(): Promise<void> {
    if (this.#running) return;
    if (!this.pagesOpen()) {
      this.#seen = new Map();
      return;
    }
    this.#running = true;
    try {
      const next = new Map<string, string>();
      for (const info of await this.targets()) {
        if (info.type !== 'page') continue;
        const now = `${info.title}\n${info.url}`;
        next.set(info.targetId, now);
        const before = this.#seen.get(info.targetId);
        if (before !== now) this.changed(info.targetId);
      }
      this.#seen = next;
    } catch {
      // The browser did not answer: the next look tries again.
    } finally {
      this.#running = false;
    }
  }
}
