/**
 * WHICH TURNS' STOP WORDS A SPEAKER READING VOUCHES FOR (`SpeakerGate.vouchesStop`), kept PER TURN: another turn that ends before a
 * vouched stop is sent (a TV's turn ending inside the stop's wait) must never take its vouch away, or the stop goes plain and queues
 * behind the work it should have ended. A stop is settled within a turn or two, so only the newest few are remembered.
 */
const TURNS_KEPT = 8;

export class VouchedTurns {
  private readonly turns: number[] = [];

  /** Turn `turn`'s reading vouches for its stop (`true`) or does not (`false`); only that turn's answer changes. */
  set(turn: number, vouched: boolean): void {
    const at = this.turns.indexOf(turn);
    if (!vouched) {
      if (at >= 0) this.turns.splice(at, 1);
    } else if (at < 0) {
      this.turns.push(turn);
      if (this.turns.length > TURNS_KEPT) this.turns.shift();
    }
  }

  has(turn: number): boolean {
    return this.turns.includes(turn);
  }
}
