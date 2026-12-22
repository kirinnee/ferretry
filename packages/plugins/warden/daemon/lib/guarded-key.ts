/** Additional checks performed inside Ferrets' conditional one-key lifecycle queue. */
export interface GuardedKey {
  readonly launch: string;
  readonly confirm: () => Promise<boolean>;
  /**
   * A SYNCHRONOUS last look, run by the runner after every read it makes and immediately before it sends the key, with nothing
   * awaited between: `false` sends nothing. Where `confirm` is the bounded last read before the runner prepares the pane, this is the
   * last word before the write.
   */
  readonly last?: () => boolean;
  /** An owner permission never falls back to the old unbound key path. */
  readonly required?: true;
}
