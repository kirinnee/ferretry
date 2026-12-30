/**
 * HOW MANY FERRETS ONE LOOK MOVES, WHERE, AND HOW MANY QUESTIONS IT ASKS: the one limiter every move trigger shares.
 *
 * Without it, thirty ferrets of one full login all went to the same roomiest login within one look (it was full minutes
 * later and each had used its one move of the hour) and each of them put its own question on the owner's agenda. A look is
 * one `run()` of the auto-move: it {@link begin}s fresh, so the first look after a start of the daemon is bound exactly like
 * every later one.
 *
 * Pure: no IO, no clock, no globals. The service owns the one instance and calls it under its one lock.
 */

/** The most ferrets one look moves by itself for a usage limit (the number a revive uses); the rest wait for the next look. */
export const MOVES_PER_LOOK = 3;

export class MoveLimiter {
  private placedTotal = 0;
  private readonly onLogin = new Map<string, number>();
  private readonly asked = new Set<string>();

  constructor(private readonly perLook: number = MOVES_PER_LOOK) {}

  /** A new look: nothing placed yet, nobody asked. */
  begin(): void {
    this.placedTotal = 0;
    this.onLogin.clear();
    this.asked.clear();
  }

  /** Whether this look may still move one more ferret. */
  room(): boolean {
    return this.placedTotal < this.perLook;
  }

  /** How many ferrets this look already sent to `login` (its credential's id: a login can have several runtimes). */
  placed(login: string): number {
    return this.onLogin.get(login) ?? 0;
  }

  /** A ferret moved to `login` in this look. */
  take(login: string): void {
    this.placedTotal += 1;
    this.onLogin.set(login, this.placed(login) + 1);
  }

  /**
   * Whether the owner may be asked about a ferret of `sourceLogin` now: once per source login per look. A second ferret of the
   * same login waits (silently; the next look finds it again) instead of putting a second question on the agenda.
   */
  mayAsk(sourceLogin: string): boolean {
    return !this.asked.has(sourceLogin);
  }

  /** The owner was asked about a ferret of `sourceLogin` in this look. */
  asking(sourceLogin: string): void {
    this.asked.add(sourceLogin);
  }
}
