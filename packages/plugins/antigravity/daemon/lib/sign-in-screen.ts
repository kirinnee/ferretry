import { stripVTControlCharacters } from 'node:util';
import { ANTIGRAVITY_SIGN_IN_HOST } from '../../contract/index.ts';

/**
 * WHAT agy 1.5.32'S FIRST-RUN SCREENS SAY, read by running the pinned program under a pseudo-terminal in a sealed HOME
 * (nothing completed; the account was never touched):
 *
 *     Welcome to the Antigravity CLI. You are currently not signed in.
 *     Select login method:
 *     > 1. Continue with Google
 *       2. Use enterprise SSO
 *     ↑/↓ Navigate · enter Select
 *
 * Enter on the first choice prints:
 *
 *     Your browser should open automatically. If not:
 *     https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=…&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&…
 *     If you aren't automatically redirected, paste the authorization code below:
 *     authorization code...
 *
 * `redirect_uri` is a HOSTED page that shows the person a code (no localhost callback), so a code is all that comes back.
 * A signed-in agy shows its idle prompt instead of the menu: 1.5.32 draws an empty `>` box over a status line that starts
 * `? for shortcuts` (seen on a signed-in host, never after a sign-in made here); the older placeholder line
 * `Describe your next engineering task here…` is still accepted.
 *
 * Everything here is pure and keyed to ONE version: an unrecognised screen is `unknown`, never a guess. The words are
 * whole-line matches, so nothing a page or a prompt echoes can pass for a screen.
 */

/** The version whose screens these are; any other fails closed (`ANTIGRAVITY_SCREEN_CHANGED`). */
export { ANTIGRAVITY_VERSION as SIGN_IN_SCREEN_VERSION } from './release.ts';

/** How much of the output is looked at: the screen is redrawn, so only the latest part says what is on it now. */
const SCREEN_TAIL_CHARACTERS = 16_384;

/**
 * Keep the latest part of `tail` after appending `chunk`. The bytes stay raw: a control sequence split across two chunks
 * is whole again once they are joined, and {@link readSignInScreen} removes the sequences when it reads.
 */
export function appendScreenText(tail: string, chunk: string): string {
  const joined = tail + chunk;
  return joined.length <= SCREEN_TAIL_CHARACTERS ? joined : joined.slice(joined.length - SCREEN_TAIL_CHARACTERS);
}

export type SignInScreen =
  /** The first-run menu with Continue with Google selected: Enter starts the browser sign-in. */
  | { readonly kind: 'menu' }
  /** The menu is shown but not as read (another order, no OAuth choice): do not press anything. */
  | { readonly kind: 'menu-changed' }
  /** The link and the code prompt. */
  | { readonly kind: 'link'; readonly url: string }
  /** agy's idle prompt: it is signed in. */
  | { readonly kind: 'signed-in' }
  | { readonly kind: 'unknown' };

const ESC = '\u001b';
const BEL = '\u0007';

/**
 * Text with every operating-system command removed (agy draws its link as a hyperlink: `ESC ] 8 ; id=… ; URL BEL text ESC ] 8 ; ; BEL`,
 * so what stays is `text`, the link as a person sees it). A command that never ends is cut at the end of the text.
 */
function withoutCommands(text: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const start = text.indexOf(`${ESC}]`, at);
    if (start < 0) return out + text.slice(at);
    out += text.slice(at, start);
    const bell = text.indexOf(BEL, start);
    const terminator = text.indexOf(`${ESC}\\`, start);
    const ends = [bell < 0 ? undefined : bell + 1, terminator < 0 ? undefined : terminator + 2].filter(
      (end): end is number => end !== undefined,
    );
    if (ends.length === 0) return out;
    at = Math.min(...ends);
  }
}

/** The visible lines: hyperlink and colour sequences removed, so a link is the text the person would see. */
const lines = (text: string): string[] =>
  stripVTControlCharacters(withoutCommands(text))
    .split(/\r?\n|\r/u)
    .map(line => line.trim());

const MENU_TITLE = 'Select login method:';
const MENU_GOOGLE_SELECTED = /^>\s*1\.\s*Continue with Google$/u;
/**
 * A signed-in agy: its idle prompt, or the first screen it draws once it IS signed in and has more to ask (agy 1.5.32, seen live in a
 * home that held a sign-in and nothing else: the colour-scheme page of its first-run onboarding, then the folder-trust question).
 * The sign-in menu is never followed by either until a sign-in has been made, so each means "the credential is written".
 * Whole lines only (the colour page draws a preview box after its title on the same row).
 */
const SIGNED_IN =
  /Describe your next engineering task here(?:\.\.\.|…)|^\? for shortcuts(?:\s{2,}.*)?$|^Choose your color scheme:(?:\s{2,}.*)?$|^Do you trust the contents of this project\?$/u;
const LINK_URL = /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/u;

/**
 * The newest screen the output shows. Later beats earlier: a link beats the menu it came from, and the idle prompt beats
 * both (agy redraws what is current).
 */
export function readSignInScreen(tail: string): SignInScreen {
  const all = lines(tail);
  if (all.some(line => SIGNED_IN.test(line))) return { kind: 'signed-in' };
  const link = [...all].reverse().find(line => LINK_URL.test(line));
  if (link !== undefined) {
    const host = new URL(link).hostname;
    return host === ANTIGRAVITY_SIGN_IN_HOST ? { kind: 'link', url: link } : { kind: 'unknown' };
  }
  if (all.includes(MENU_TITLE))
    return all.some(line => MENU_GOOGLE_SELECTED.test(line)) ? { kind: 'menu' } : { kind: 'menu-changed' };
  return { kind: 'unknown' };
}
