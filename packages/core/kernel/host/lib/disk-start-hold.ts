/** Nearly full starts holding below 5%; a readable 6% releases it. Invalid/missing is no opinion, never a stale hold. */
export class DiskStartHold {
  private held = false;

  sample(free: number | undefined): boolean {
    this.held =
      free !== undefined &&
      Number.isFinite(free) &&
      free >= 0 &&
      free <= 1 &&
      (free < 0.05 || (this.held && free < 0.06));
    return this.held;
  }
}
