import { runtimeNamed } from './auto-move.ts';
import type { PackFleetFacts } from './foreign.ts';

/**
 * Whether the login a runtime runs on is signed in right now, from Logins' own facts: `true` only when the login has a recorded
 * sign-in counter AND no ended sign-in. A runtime or login the facts do not hold, or one with no health entry (a damaged health
 * file leaves a login with neither a counter nor an ended mark), is `undefined`: unknown must never read as signed in, because
 * signed in settles a "its login ended" notice.
 */
export function loginSignedIn(facts: PackFleetFacts, agent: string): boolean | undefined {
  const runtime = facts.runtimes.find(row => runtimeNamed(row, agent));
  const login = runtime === undefined ? undefined : facts.credentials.find(row => row.id === runtime.credential.id);
  if (login === undefined || login.signInCounter === undefined) return undefined;
  return login.ended === undefined;
}
