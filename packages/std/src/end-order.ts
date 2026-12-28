/**
 * WHO IS ENDED FIRST WHEN A LINUX COMPUTER RUNS OUT OF MEMORY (docs/ferret-limits.md, "Who is ended first").
 *
 * The kernel ends the process with the highest score: what it holds, in thousandths of the memory, plus the number in its
 * `/proc/<pid>/oom_score_adj` (0 to 1000 here). Every process under a user's systemd manager starts at 200, the daemon and
 * the ferrets alike, so the BIGGEST one was ended, and that is often the daemon. These numbers put an order in: with 700
 * between the daemon and a ferret, a small ferret still ends before a daemon that holds two thirds of the computer.
 *
 * A number is a wish about the order, never a limit and never a lock: a process of the same user may set its own back
 * (down to what its session began with), so this protects against running out, not against a hostile program.
 */
export const END_ORDER = Object.freeze({
  /** The daemon itself: it lowers its own number to this when it starts, and never raises it. */
  daemon: 100,
  /** The daemon's own helper processes (`fyd tails`, `fyd work`): started again by themselves. */
  helper: 300,
  /** A terminal a person opened: before the daemon, after every ferret. */
  person: 500,
  /** A ferret, what it starts, and every other child of the daemon (the agents' Chrome). */
  ferret: 800,
  /** Speech: the first to go, and it comes back at its next use. */
  voice: 1000,
});
