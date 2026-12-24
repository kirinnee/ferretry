import { clipAtWord, clipLines, NOTICE_LINE_LENGTH, NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';

/**
 * The title of a spend limit notice: the budget's own while it fits. A longer one leaves the amount to the details and cuts the login's
 * name, which the details hold whole.
 */
export function limitTitle(title: string, login: string, period: 'daily' | 'weekly'): string {
  if (title.length <= NOTICE_TITLE_LENGTH) return title;
  const said = ` hit its ${period} spend limit`;
  return `${clipAtWord(login, NOTICE_TITLE_LENGTH - said.length)}${said}`;
}

/**
 * The words of an Asks notice made from a body of lines: the first line is the `why` (cut at a word), every other line is a point of
 * the `context`. A first line that had to be cut is kept whole as the first point, so nothing the body said is lost.
 */
export function noticeWords(body: string): { readonly why: string; readonly context?: string } {
  const [first = '', ...rest] = body.split(/\r?\n/u);
  const why = clipAtWord(first, NOTICE_LINE_LENGTH);
  const lines = why === first.trim() ? rest : [first, ...rest];
  const context = clipLines(lines.join('\n'), 8_000);
  return context === '' ? { why } : { why, context };
}
