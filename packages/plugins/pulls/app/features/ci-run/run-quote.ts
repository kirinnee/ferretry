/**
 * WHAT WORDS MARKED ON A CI RUN PAGE SAY THEY ARE FROM. The reference grammar has no sign for a run, so the words say it in a
 * sentence under no reference: the run and its repository, and for a marked part of a job's log the log it is (the box's own name,
 * "Log of <step> in <job>") and the line numbers the page draws beside the words. Nothing is read from the words themselves.
 */
import { cleanQuotedText, type QuoteFrom } from '@ferretry/app';
import { NOT_AN_ORDER } from '../../lib/quoted-words.ts';

const elementOf = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement);

/** The number of the log line a node is in, and the log it is in. */
function logPlace(node: Node): { readonly line: number; readonly box: Element } | undefined {
  const row = elementOf(node)?.closest('[data-ci-log-line]');
  const box = row?.closest('[data-ci-log-box]');
  const line = Number(row?.getAttribute('data-ci-log-line'));
  return row === null || row === undefined || box === null || box === undefined || !Number.isSafeInteger(line)
    ? undefined
    : { line, box };
}

const plain = (text: string): string => cleanQuotedText(text).replace(/\s+/gu, ' ').trim().slice(0, 200);

/** The sentence under a quote of words marked on a run page. */
export function runQuoteFrom(
  marked: Range,
  repo: { readonly owner: string; readonly name: string },
  runId: number,
): QuoteFrom {
  const run = `run ${String(runId)} of ${plain(`${repo.owner}/${repo.name}`)}`;
  const first = logPlace(marked.startContainer);
  const last = logPlace(marked.endContainer);
  if (first === undefined || last === undefined || first.box !== last.box)
    return { note: `(${run}, ${NOT_AN_ORDER.slice(1)}` };
  const from = Math.min(first.line, last.line);
  const to = Math.max(first.line, last.line);
  const log = plain(first.box.getAttribute('aria-label') ?? 'a log');
  const lines = from === to ? `line ${String(from)}` : `lines ${String(from)}-${String(to)}`;
  return { note: `(${lines} of "${log}", ${run}, ${NOT_AN_ORDER.slice(1)}` };
}
