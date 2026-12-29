/**
 * How a ferret's text, or a text from GitHub, stands in a question: as DATA. Every value is in code it cannot close, and every sign nobody
 * sees (line ends in a line, direction and zero-width signs, odd spaces) is written out, so what is shown is what is sent.
 */

/** Signs that show nothing or turn the text around: controls, format signs, line and paragraph ends, every space but the plain one, and unassigned ones. */
const UNSEEN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}\u115f\u1160\u3164\uffa0\p{Variation_Selector}]|(?! )\p{Zs}/gu;
const written = (sign: string): string =>
  `<U+${(sign.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}>`;

/** One line: every unseen sign written out, the line end too. */
const inOneLine = (text: string): string => text.replace(UNSEEN, written);

/** Several lines: a plain line end stays one, everything else is as in one line. */
const inLines = (text: string): string => text.split('\n').map(inOneLine).join('\n');

const fence = (text: string, least: number): string =>
  '`'.repeat(Math.max(least, 1 + Math.max(0, ...(text.match(/`+/gu) ?? []).map(run => run.length))));

/** A value inside a sentence. */
export function code(text: string): string {
  const shown = inOneLine(text);
  if (shown.trim() === '') return shown === '' ? '(empty)' : `(${shown.length} spaces)`;
  const marks = fence(shown, 1);
  // Markdown takes one space off each side when both have one: put there, so a value's own space or backtick at an end stays.
  const pad = /^[` ]|[` ]$/u.test(shown) ? ' ' : '';
  return `${marks}${pad}${shown}${pad}${marks}`;
}

/** A value in a block of its own. */
export function block(text: string): string {
  const shown = inLines(text);
  const marks = fence(shown, 3);
  return `${marks}\n${shown}\n${marks}`;
}

/** A fact that only helps to recognise a thing may be cut, and says so; what is SENT never is. */
export const short = (text: string, max = 120): string =>
  text.length <= max ? code(text) : `${code([...text].slice(0, max).join(''))} (its first ${max} signs)`;

const PLAIN = /^[A-Za-z0-9._/:@=+-]+$/u;

/** The command, one flag to a line, in the order it is sent; a value of several lines gets a block of its own below, under its flag's name. */
export function commandText(argv: readonly string[], valued: (flag: string) => boolean): string {
  const lines: string[] = [];
  const long: string[] = [];
  const show = (value: string, flag: string): string => {
    if (value.includes('\n')) {
      long.push(`${code(flag)}, the whole text:\n\n${block(value)}`);
      return '(the text below)';
    }
    return PLAIN.test(value) ? value : JSON.stringify(value);
  };
  lines.push(`gh ${argv.slice(0, 2).join(' ')}`);
  for (let at = 2; at < argv.length; at++) {
    const arg = argv[at] as string;
    if (arg.startsWith('--') && arg.includes('=')) {
      const flag = arg.slice(0, arg.indexOf('='));
      lines.push(`  ${flag}=${show(arg.slice(flag.length + 1), flag)}`);
    } else if (arg.startsWith('-') && valued(arg) && at + 1 < argv.length)
      lines.push(`  ${arg} ${show(argv[++at] as string, arg)}`);
    // A bare number (of an issue, a run) needs no line of its own: the buttons then stand higher on a phone.
    else if (/^[0-9]{1,12}$/u.test(arg)) lines.push(`${lines.pop()} ${arg}`);
    else lines.push(`  ${show(arg, 'The name')}`);
  }
  return [block(lines.join('\n')), ...long].join('\n\n');
}
