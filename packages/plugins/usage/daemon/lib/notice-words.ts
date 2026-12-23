import { clipAtWord, clipLines, NOTICE_LINE_LENGTH } from '@ferretry/core-asks/contract/v2';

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
