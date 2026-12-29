import { stripVTControlCharacters } from 'node:util';
import { KIRO_SIGN_IN_HOSTS, type KiroSignInWay } from '../../contract/index.ts';

/**
 * WHAT `kiro-cli login --use-device-flow` SAYS, read by running the pinned 3.11.1 under a pseudo-terminal in an empty home
 * (2026-12-28; nobody signed in):
 *
 *      Select login method
 *     ❯ Use with Builder ID
 *       Use with Google
 *       Use with GitHub
 *       Use with Your Organization
 *
 * Each arrow draws the four lines again. Enter on Google or GitHub prints
 *
 *     ✔ Select login method · Use with Google
 *     To sign in with Google, visit:
 *       https://app.kiro.dev/account/device?user_code=…&login_provider=…
 *     And confirm the code: ABCD-EFGH
 *
 * and on Builder ID `Confirm the following code in the browser`, `Code: …`, `Open this URL: https://view.awsapps.com/start/…`.
 * `--social google` is NOT obeyed by 3.11.1 (it shows the same menu), which is why the menu is pressed at all.
 *
 * THE MENU READ WORD FOR WORD IS THE GUARD, not the version: the same words under a newer Kiro are pressed, one word other and no key
 * is. Everything here is pure; whole lines only.
 */

const TITLE = 'Select login method';
const CHOSEN = '✔ Select login method · ';

/** The four lines, in their order. */
export const KIRO_MENU = [
  'Use with Builder ID',
  'Use with Google',
  'Use with GitHub',
  'Use with Your Organization',
] as const;

/** Which line of the menu each way is, and the name Kiro then says. */
const LINE: Readonly<Record<KiroSignInWay, (typeof KIRO_MENU)[number]>> = {
  google: 'Use with Google',
  github: 'Use with GitHub',
  'builder-id': 'Use with Builder ID',
};
const PROVIDER = { google: 'Google', github: 'GitHub' } as const;

/** How much of the output is kept: the menu and the link fit many times. */
const SCREEN_TAIL_CHARACTERS = 16_384;

/** The latest part of the output, raw: a control sequence cut between two chunks is whole again once they are joined. */
export const appendScreenText = (tail: string, chunk: string): string => (tail + chunk).slice(-SCREEN_TAIL_CHARACTERS);

const ESC = '\u001b';
const BEL = '\u0007';

/** Operating-system commands (a hyperlink around a text, a window title) taken out whole, so a link is only the text a person sees. */
function withoutCommands(text: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const start = text.indexOf(`${ESC}]`, at);
    if (start < 0) return out + text.slice(at);
    out += text.slice(at, start);
    const ends = [[text.indexOf(BEL, start), 1] as const, [text.indexOf(`${ESC}\\`, start), 2] as const].flatMap(
      ([index, length]) => (index < 0 ? [] : [index + length]),
    );
    if (ends.length === 0) return out;
    at = Math.min(...ends);
  }
}

/** The lines that have ended, without colour and link signs; `last` is the one still being written (Kiro may stop after it). */
export function screenLines(text: string): { readonly whole: readonly string[]; readonly last: string } {
  const all = stripVTControlCharacters(withoutCommands(text))
    .split(/\r?\n|\r/u)
    .map(line => line.trimEnd());
  const last = all.pop() ?? '';
  return { whole: all.filter(line => line !== ''), last };
}

export type KiroMenuReading =
  /** No menu yet, or one still being drawn. */
  | { readonly kind: 'waiting' }
  /** The menu word for word: the marked line, and how often it has been drawn. */
  | { readonly kind: 'menu'; readonly marked: number; readonly drawn: number }
  | { readonly kind: 'changed' };

/** The menu, once Kiro has stopped writing for a moment (`lines` with the unfinished last one). */
export function readKiroMenu(lines: readonly string[]): KiroMenuReading {
  const title = lines.findIndex(line => line.trim() === TITLE);
  if (title < 0) return { kind: 'waiting' };
  const items = lines.slice(title + 1);
  const read = items.map(line => /^(❯| ) (\S.*)$/u.exec(line));
  if (read.some((item, index) => item?.[2] !== KIRO_MENU[index % KIRO_MENU.length])) return { kind: 'changed' };
  if (items.length === 0 || items.length % KIRO_MENU.length !== 0) return { kind: 'waiting' };
  const marks = read.slice(-KIRO_MENU.length).flatMap((item, index) => (item?.[1] === '❯' ? [index] : []));
  return marks.length === 1 && marks[0] !== undefined
    ? { kind: 'menu', marked: marks[0], drawn: items.length / KIRO_MENU.length }
    : { kind: 'changed' };
}

/** The one key that brings the mark to the asked line, or picks it. */
export function kiroMenuKey(marked: number, way: KiroSignInWay): string {
  const wanted = KIRO_MENU.indexOf(LINE[way]);
  return marked === wanted ? '\r' : marked < wanted ? `${ESC}[B` : `${ESC}[A`;
}

/**
 * The link as the page may open it, or nothing. https only, the host word for word the one of THIS way, no name, password or port before
 * or after it. What is answered is built from the parsed address, never the text Kiro printed.
 */
export function kiroSignInLink(text: string, way: KiroSignInWay): string | undefined {
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  const plain =
    url.protocol === 'https:' &&
    url.hostname === KIRO_SIGN_IN_HOSTS[way] &&
    url.username === '' &&
    url.password === '' &&
    url.port === '';
  return plain && url.href.length <= 2048 ? url.href : undefined;
}

export type KiroGrantReading =
  | { readonly kind: 'waiting' }
  | { readonly kind: 'grant'; readonly url: string; readonly code: string }
  /** Kiro picked another line, or named a link that is not this way's. */
  | { readonly kind: 'refused' };

const CODE = '([A-Za-z0-9]{4}-[A-Za-z0-9]{4})';

/** The link and the code after Enter: both or nothing. */
export function readKiroGrant(lines: readonly string[], way: KiroSignInWay): KiroGrantReading {
  const chosen = lines.findIndex(line => line.trimStart().startsWith(CHOSEN));
  if (chosen < 0) return { kind: 'waiting' };
  if (lines[chosen]?.trimStart() !== `${CHOSEN}${LINE[way]}`) return { kind: 'refused' };
  const after = lines.slice(chosen + 1).map(line => line.trim());
  const social = way === 'builder-id' ? undefined : after.indexOf(`To sign in with ${PROVIDER[way]}, visit:`);
  const link =
    social === undefined
      ? after.flatMap(line => /^Open this URL: (\S+)$/u.exec(line)?.[1] ?? [])[0]
      : social < 0
        ? undefined
        : after[social + 1];
  const says = new RegExp(social === undefined ? `^Code: ${CODE}$` : `^And confirm the code: ${CODE}$`, 'u');
  const code = after.flatMap(line => says.exec(line)?.[1] ?? [])[0];
  if (link === undefined || code === undefined) return { kind: 'waiting' };
  const url = kiroSignInLink(link, way);
  return url === undefined ? { kind: 'refused' } : { kind: 'grant', url, code };
}
