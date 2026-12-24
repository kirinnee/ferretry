import { type PageLine, pageLines } from '../ui/page-line-store.ts';

/** What the page's lines say now, newest first, in the words a person reads: a menu that is shut or gone changes nothing of it. */
export const pageSays = (kind?: PageLine['kind']): readonly string[] =>
  pageLines
    .read()
    .filter(line => kind === undefined || line.kind === kind)
    .map(line => `${line.ferret === undefined ? '' : (line.name ?? 'A ferret')}${line.says}`);
