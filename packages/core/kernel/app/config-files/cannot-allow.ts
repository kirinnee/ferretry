/**
 * A held change whose words say "you cannot allow it here" has NO Allow: the machine refuses to put it into effect (the
 * daemon's own `cannotBeAllowed`, `host/config/held-for-agents.ts`), so a button that asks the passkey first and is refused
 * after is a button that lies. The app reads the fact from the sentences it already gets, with the same words as the daemon
 * (a unit row holds the two texts equal): no new field on the wire.
 */
export const CANNOT_ALLOW_WORDS = 'you cannot allow it here';

/** Whether any sentence of a held change says it cannot be allowed here. */
export const cannotBeAllowedHere = (changes: readonly string[]): boolean =>
  changes.some(change => change.includes(CANNOT_ALLOW_WORDS));
