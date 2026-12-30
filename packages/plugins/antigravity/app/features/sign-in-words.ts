import type { AntigravitySignIn } from '../../contract/index.ts';

/**
 * What the sign-in says, in one place. The app signs in to the host store; a ferret's launch checks and shares that
 * sign-in through the kernel. The launch remains the check that a usable sign-in file exists.
 */
export const SIGNED_IN_WORDS = 'Signed in on this machine. Start an Antigravity ferret to use it.';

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
    case 'confirming':
      return 'Antigravity has your code.';
    case 'signed-in':
      return SIGNED_IN_WORDS;
    case 'failed':
      return `${state.reason}. ${state.remedy}`;
  }
}
