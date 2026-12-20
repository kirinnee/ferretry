/**
 * THE ONE CAUSE THE SCHEDULER GIVES A RUN IT ENDED. A run's own end row is the only record of who ended it: the scheduler's pause (the
 * board's `pause` order, then its `stop` order for an emergency) writes THIS reason, and everyone else (`fy round stop`, a refusal, a
 * crash end, the Warden) writes their own. The board resumes a make task's rounds only for a run that carries this reason, so an
 * explicit stop is never undone, whatever order the pause request and the stop came in.
 */
export const PAUSED_END =
  'paused for an emergency: its round ended, so the rounds stopped (the rounds so far are kept; the scheduler starts them again when the plan gives the task a slot, or start them yourself)';
