/**
 * Which logins a ferret means with `fy show sign-in [login or tool]`: read once, here, by the command that answers the ferret
 * and by the card its chat draws for that command, so the two never name different ones.
 */
import { harnessWords, supportedHarnessKeys } from './harness-words.ts';
import { loginNeed } from './login-need.ts';
import type { LoginView } from './wire.ts';

export type SignInAsked =
  /** The logins meant: one, or several that all fit. */
  | { readonly kind: 'logins'; readonly logins: readonly LoginView[] }
  /** Nothing was named and no login waits for the person. */
  | { readonly kind: 'none' }
  /** No login and no tool has that name here. */
  | { readonly kind: 'unknown' };

const same = (word: string | undefined, asked: string): boolean => word?.trim().toLowerCase() === asked;

/** The tool a word names, in any of the ways a person says it: `claude`, `Claude Code`, `claude-code`, `ChatGPT`. */
const toolNamed = (asked: string): string | undefined =>
  supportedHarnessKeys().find(key => {
    const words = harnessWords(key);
    return [key, words?.name, words?.short, words?.commandWord, words?.account].some(word => same(word, asked));
  });

/**
 * The logins `named` means: one by its id, its label or its email; else those of a tool. Of several, only the ones that wait
 * for the person, unless none does (then "sign me in again" may mean any). With no name: every login that waits.
 */
export const signInAsked = (named: string, logins: readonly LoginView[]): SignInAsked => {
  const asked = named.trim().toLowerCase();
  const waiting = logins.filter(login => loginNeed(login) !== undefined);
  if (asked === '') return waiting.length === 0 ? { kind: 'none' } : { kind: 'logins', logins: waiting };
  const byId = logins.find(login => same(login.id, asked));
  if (byId !== undefined) return { kind: 'logins', logins: [byId] };
  const tool = toolNamed(asked);
  const found = logins.filter(login => same(login.label, asked) || same(login.email, asked));
  const meant =
    found.length > 0
      ? found
      : logins.filter(login => login.disabled === undefined && login.harnesses.some(harness => harness === tool));
  if (meant.length === 0) return { kind: 'unknown' };
  const needed = meant.filter(login => waiting.includes(login));
  return { kind: 'logins', logins: needed.length > 0 ? needed : meant };
};
