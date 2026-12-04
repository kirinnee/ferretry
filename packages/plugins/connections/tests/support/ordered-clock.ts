/** A clock whose timers (and any scripted arrival) run in the order of their absolute time, the clock moving to each. */
export class OrderedClock {
  at = 0;
  readonly #queue: { readonly at: number; readonly run: () => void }[] = [];
  after = (delay: number, run: () => void): void => void this.#queue.push({ at: this.at + delay, run });
  now = (): number => this.at;
  /** Every delay armed and not yet run, soonest first: what a test reads to see a wait and its jitter. */
  pendingDelays(): number[] {
    return this.#queue.map(item => item.at - this.at).sort((a, b) => a - b);
  }
  /** Runs everything due up to and including `time`. */
  runTo(time: number): void {
    for (;;) {
      const due = this.#queue.filter(item => item.at <= time).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.#queue.splice(this.#queue.indexOf(due), 1);
      this.at = due.at;
      due.run();
    }
    this.at = time;
  }
}
