import type { AntigravitySignIn } from '../../contract/index.ts';

/**
 * What the sign-in says, in one place. `signed-in` is honest about ferrets: agy keeps its sign-in where it runs, and a
 * ferret's agy runs in its own private home, so a sign-in made here is not yet one a ferret can use (Known gaps in the
 * README). It never says "Ready".
 */
export const SIGNED_IN_WORDS = 'Signed in on this machine. Ferrets can’t use it yet (next update).';

export function wordsOf(state: AntigravitySignIn): string {
  switch (state.state) {
    case 'idle':
      return 'Sign in with your Google account, right here. No terminal needed.';
    case 'starting':
      return 'Starting the Antigravity sign-in…';
    case 'awaiting-code':
      return state.lastCode === 'rejected'
        ? 'Antigravity did not take that code. Open the page again and paste the whole code it shows.'
        : 'Open Google’s sign-in page, sign in, then copy the code it shows and paste it here.';
    case 'signed-in':
      return SIGNED_IN_WORDS;
    case 'failed':
      return `${state.reason}. ${state.remedy}`;
  }
}
