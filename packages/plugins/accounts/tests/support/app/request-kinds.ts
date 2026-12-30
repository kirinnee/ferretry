import { readFileSync } from 'node:fs';

/**
 * EVERY REQUEST KIND the Accounts app half registers with the Requests modal, in registration order. The shell hides the ids
 * from a test (it hands out the kinds only), so a test that counts the kinds counts THIS list, and
 * {@link registeredRequestKinds} proves the list is exactly what `request-kind.tsx` registers: a new kind turns that one
 * check red and names the new id, instead of turning four unrelated counts red.
 */
export const ACCOUNT_REQUEST_KINDS = [
  'accounts.sign-in',
  'accounts.sign-in-grant',
  'accounts.sign-in-stop',
  'accounts.password-change',
  'accounts.ssh-grant',
  'accounts.project-rule-fill',
] as const;

/** The ids `request-kind.tsx` passes to `useRegisterRequestKind`, read from its source. */
export function registeredRequestKinds(): readonly string[] {
  const source = readFileSync(
    new URL('../../../app/features/sign-in-approval/request-kind.tsx', import.meta.url),
    'utf8',
  );
  return [...source.matchAll(/useRegisterRequestKind\(daemon, '([^']+)'/gu)].map(match => match[1] ?? '');
}
