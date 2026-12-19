import { type ClaimOutcome, SPEAKER_CLAIM_SHOWN_MS, SPEAKER_CLAIMS_MAX } from '../../../contract/speaker.ts';

/** How the person's claims ended (the newest few), each repeated in the snapshots of the next {@link SPEAKER_CLAIM_SHOWN_MS}, then gone. */
export class ClaimLog {
  private entries: { readonly outcome: ClaimOutcome; readonly untilMs: number }[] = [];

  constructor(private readonly nowMs: () => number) {}

  /** A claim ended: it replaces an earlier outcome of the same turn. */
  add(outcome: ClaimOutcome): void {
    const untilMs = this.nowMs() + SPEAKER_CLAIM_SHOWN_MS;
    this.entries = [...this.entries.filter(each => each.outcome.turn !== outcome.turn), { outcome, untilMs }].slice(
      -SPEAKER_CLAIMS_MAX,
    );
  }

  /** The outcomes still worth showing now (the old ones are forgotten). */
  live(): ClaimOutcome[] {
    const nowMs = this.nowMs();
    this.entries = this.entries.filter(each => each.untilMs > nowMs);
    return this.entries.map(each => each.outcome);
  }
}
