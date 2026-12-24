/**
 * What a login waits for, decided from its own status word and its provider's refusal of a key: a sign-in, or a key for a
 * login that is one. One place, so the app's cards and `fy` never disagree about which login needs the person.
 */
import { keyRefused } from './quota-notes.ts';
import type { LoginView } from './wire.ts';

export type LoginNeed = 'sign-in' | 'key';

/** Nothing for a login that works, and nothing for one the person switched off themselves. */
export const loginNeed = (login: LoginView): LoginNeed | undefined => {
  if (login.disabled !== undefined || (login.status.word !== 'needs_sign_in' && !keyRefused(login))) return undefined;
  return login.store === 'environment' ? 'key' : 'sign-in';
};
