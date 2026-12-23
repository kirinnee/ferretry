import type { LoginView } from './wire.ts';

/**
 * The two `unknown` quota notes that mean "nothing to read, and nothing is wrong": a local model, and a provider with
 * no quota endpoint yet. Every other note on an `unknown` reading is a real fault (a refused key, a missing secret)
 * and a login card must keep showing it. The usage plugin writes these; the login card compares to them.
 */
export const QUOTA_NO_NUMBERS_NOTES = {
  local: 'A local model has no quota and no bill.',
  nothingPriced: 'This provider has no quota endpoint, and no session on this login has been priced yet.',
} as const;

/**
 * The note of a login whose provider said no to its key: 401, or its own words for that. Never a timeout or no network, and never a
 * 403: that key may be good and only not allowed to read usage, or something in front of the provider answered.
 */
export const QUOTA_KEY_REFUSED_NOTE = 'The provider refused this login’s key, so its quota could not be read.';

/**
 * Whether the provider refused this login's stored key when its usage was last asked. A screen says "Key refused" for it; the
 * login's status stays what it is, because a key refused there may still be good for the model, so it never blocks a start.
 */
export const keyRefused = (login: Pick<LoginView, 'store' | 'status' | 'usage'>): boolean =>
  login.store === 'environment' &&
  login.status.word === 'ready' &&
  login.usage.provider?.note === QUOTA_KEY_REFUSED_NOTE;
