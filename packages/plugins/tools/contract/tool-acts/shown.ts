/**
 * How a ferret's words stand in a question: as DATA. Every value is in code it cannot close, and every sign nobody sees (line ends in a
 * line, direction and zero-width signs, odd spaces) is written out, so what is shown is what is run.
 */

const UNSEEN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}\u115f\u1160\u3164\uffa0\p{Variation_Selector}]|(?! )\p{Zs}/gu;
const written = (sign: string): string =>
  `<U+${(sign.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}>`;

/** One line: every unseen sign written out, the line end too. */
export const inOneLine = (text: string): string => text.replace(UNSEEN, written);

const fence = (text: string, least: number): string =>
  '`'.repeat(Math.max(least, 1 + Math.max(0, ...(text.match(/`+/gu) ?? []).map(run => run.length))));

/** A value inside a sentence. */
export function code(text: string): string {
  const shown = inOneLine(text);
  if (shown.trim() === '') return shown === '' ? '(empty)' : `(${shown.length} spaces)`;
  const marks = fence(shown, 1);
  const pad = /^[` ]|[` ]$/u.test(shown) ? ' ' : '';
  return `${marks}${pad}${shown}${pad}${marks}`;
}

/** Several lines in a block of their own that the text cannot close. A plain line end stays one. */
export function block(text: string): string {
  const shown = text.split('\n').map(inOneLine).join('\n');
  const marks = fence(shown, 3);
  return `${marks}\n${shown}\n${marks}`;
}

/** An argument as a shell would need it written: plain words as they are, anything else in quotes. */
export const argText = (arg: string): string => (/^[A-Za-z0-9._/:@=+,%-]+$/u.test(arg) ? arg : JSON.stringify(arg));
