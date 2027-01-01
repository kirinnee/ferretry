/**
 * The bounds on a frame that runs code — every number the parent and the frame must agree on, in a module with no dependency, for the frames'
 * bootstraps are size-reviewed inline scripts that import it.
 *
 * `readyDeadlineMs` bounds a handshake and is stood down when the handshake completes. The lifetime is the HARD watchdog: it is armed when the frame
 * mounts and no message the frame sends can clear it, because the frame is exactly the thing it exists to bound.
 */
export const FY_RENDER_SANDBOX_LIMITS = {
  /** How long the shell has to announce itself before the parent gives up. */
  readyDeadlineMs: 5_000,
  /** A page's total life: a reader may be working through an explanation. It bounds how LONG author code may run, never how hard. */
  htmlLifetimeMs: 600_000,
  /**
   * The tallest a frame may grow, whatever height the page reports. The page never scrolls inside itself (the frame takes its height), so this is
   * generous: a visualization with its controls fits with room to spare. Past this the page is clipped.
   */
  htmlInlineMaxHeightPx: 1200,
  /**
   * How long a page may go without its heartbeat, while the tab is visible, before it is
   * stopped as unresponsive. Five beats missed: long enough that one slow frame never trips it, short
   * enough that a page stuck in a loop does not keep the reader's machine busy for long.
   */
  htmlStallMs: 5_000,
  /** Every string the frame puts on the wire is cut to this. */
  messageCharacters: 300,
  /** The largest width or height a frame may report. */
  maxDimension: 8192,
} as const;
