/**
 * The two `unknown` quota notes that mean "nothing to read, and nothing is wrong": a local model, and a provider with
 * no quota endpoint yet. Every other note on an `unknown` reading is a real fault (a refused key, a missing secret)
 * and a login card must keep showing it. The usage plugin writes these; the login card compares to them.
 */
export const QUOTA_NO_NUMBERS_NOTES = {
  local: 'A local model has no quota and no bill.',
  nothingPriced: 'This provider has no quota endpoint, and no session on this login has been priced yet.',
} as const;
