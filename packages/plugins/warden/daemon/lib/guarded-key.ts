/** Additional checks performed inside Ferrets' conditional one-key lifecycle queue. */
export interface GuardedKey {
  readonly launch: string;
  readonly confirm: () => Promise<boolean>;
  /** An owner permission never falls back to the old unbound key path. */
  readonly required?: true;
}
