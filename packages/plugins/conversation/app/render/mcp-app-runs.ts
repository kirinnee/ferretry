/**
 * A FERRET'S RUNS, as the chat page's own store sees them — the owner of "Allow this tool until the ferret stops".
 *
 * A run is one start of the ferret: it ends when the ferret is seen stopped, and a new one begins at the next start. This is
 * deliberately NOT something a row on screen decides: a row that was never mounted when the ferret stopped would never have
 * cleared its grant. The page observes the ferret's own status and clears here, for every row at once.
 *
 *  - the run id changes at every stop and at every observed new launch, so a grant made in one run can never match the next;
 *  - the end of a run clears every grant of that run, and `dispose` clears every run of the ferret (the page is leaving);
 *  - what is NOT seen cannot be cleared: a stop and restart that both fall between two reads of the ferret's summary changes
 *    nothing here. The grants live in this page's memory only, so the window is the page's own lifetime and one read interval.
 */
import type { McpAppGrants } from './mcp-app-bridge.ts';

/** The chat's words for a ferret that is no longer running (`chat-session.ts`, `isTerminalSessionStatus`). */
const ENDED = new Set(['stopped', 'completed', 'failed']);

export class McpAppRuns {
  #epoch = 0;
  #seen: string | undefined;

  constructor(
    private readonly ferretId: string,
    private readonly grants: McpAppGrants,
  ) {}

  /** The run the ferret is in now. */
  get runId(): string {
    return `${this.ferretId}#${this.#epoch}`;
  }

  /**
   * One read of the ferret's status. Returns true when the run changed. A ferret the chat has not read (`unread`) says nothing,
   * and neither does a status already seen.
   */
  observe(status: string): boolean {
    if (status === 'unread' || status === this.#seen) return false;
    const before = this.#seen;
    this.#seen = status;
    // Ending is the stop; `starting` after anything but a first sight is a new launch.
    const ends = ENDED.has(status) && before !== undefined && !ENDED.has(before);
    const relaunch = status === 'starting' && before !== undefined && before !== 'starting' && !ENDED.has(before);
    if (!ends && !relaunch) return false;
    this.#end();
    return true;
  }

  #end(): void {
    this.grants.clearRun(this.runId);
    this.#epoch += 1;
  }

  /** The page is leaving: nothing of this ferret outlives it. */
  dispose(): void {
    this.grants.clearFerret(this.ferretId);
  }
}
