export interface BehindInput {
  /** The ferrets running now. */
  readonly running: readonly string[];
  /** The servers each ferret's launch would be given a wrapper for now (a ferret whose launch could not be read has no entry). */
  readonly bound: ReadonlyMap<string, ReadonlySet<string>>;
  readonly server: string;
  /** The ferrets that hold a grant on the server, and whether the wrapper has moved since. */
  readonly holders: ReadonlyMap<string, { readonly moved: boolean; readonly refused?: boolean }>;
  /** The sign-in was refused since a token was last handed over: a harness may have dropped the server even where a grant is held. */
  readonly refused?: boolean;
}

/**
 * THE FERRETS BEHIND ON ONE SERVER: running ferrets whose launch would carry it now but who cannot call it: they hold no grant
 * (they started while the server was left out), their grant is for an address the wrapper moved from, or the sign-in was refused
 * and a harness may have given the server up. Total: a ferret whose launch could not be read is not named.
 */
export function ferretsBehind(input: BehindInput): readonly string[] {
  return input.running.filter(ferret => {
    if (input.bound.get(ferret)?.has(input.server) !== true) return false;
    const held = input.holders.get(ferret);
    return held === undefined || held.moved || held.refused === true || input.refused === true;
  });
}
