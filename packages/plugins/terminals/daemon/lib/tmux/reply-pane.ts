import type { RunnerReplyPane } from '@ferretry/core-ferrets/contract';
import { paneShowsActiveWork } from './pane.ts';

/** How long one capture of a pane is held for a pane draft: any number of readers inside it cost one capture. */
const REPLY_PANE_FRESH_MS = 150;

/** The most panes' captures held at once (each holds one masked screen for at most {@link REPLY_PANE_FRESH_MS}). */
const MAX_HELD = 64;

/** The pane's size from tmux's `#{pane_width}|#{pane_height}`, or `undefined` when it did not answer a size. */
export function parsePaneSize(stdout: string): { readonly columns: number; readonly rows: number } | undefined {
  const [width, height] = stdout.trim().split('|');
  const columns = Number(width);
  const rows = Number(height);
  return Number.isInteger(columns) && columns > 0 && Number.isInteger(rows) && rows > 0 ? { columns, rows } : undefined;
}

/**
 * A pane draft's capture from the MASKED text of the scrollback and the screen (`capture-pane -p -S -400`, which ends at
 * the bottom of the visible screen). Whether the harness is at work is read on the visible rows alone, the last `rows`
 * lines: an interrupt hint left in the scrollback is history.
 */
export function replyPaneOf(
  masked: string,
  size: { readonly columns: number; readonly rows: number },
): RunnerReplyPane {
  const visible = masked.split('\n').slice(-size.rows).join('\n');
  return { alive: true, dead: false, activeWork: paneShowsActiveWork(visible), columns: size.columns, screen: masked };
}

/** A pane that tmux kept after its process exited: nothing of its screen is read. */
export const DEAD_REPLY_PANE: RunnerReplyPane = { alive: true, dead: true, activeWork: false, columns: 0, screen: '' };

/**
 * Reads held for {@link REPLY_PANE_FRESH_MS}, one per key, and shared while one is in flight: a second ask for the same
 * pane inside the window gets the first's answer, not a second capture. The clock is the caller's (`now`, in ms).
 */
export class FreshReads<V> {
  readonly #held = new Map<string, { readonly at: number; readonly read: Promise<V> }>();
  constructor(private readonly freshMs: number = REPLY_PANE_FRESH_MS) {}

  get(key: string, now: number, read: () => Promise<V>): Promise<V> {
    const held = this.#held.get(key);
    if (held !== undefined && now >= held.at && now - held.at < this.freshMs) return held.read;
    const next = { at: now, read: read() };
    this.#held.delete(key);
    this.#held.set(key, next);
    for (const oldest of this.#held.keys()) {
      if (this.#held.size <= MAX_HELD) break;
      this.#held.delete(oldest);
    }
    return next.read;
  }
}
