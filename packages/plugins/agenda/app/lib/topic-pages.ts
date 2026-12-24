/**
 * THE TOPIC'S PAGES, PURE (topic pages, plan 2): which tab key the address carries, which lines of a page are `:::view <id>`, and which
 * data page a view id belongs to. Plain values in, plain values out: no read, no DOM.
 *
 * The address's `?tab=` carries ONE key: a built-in tab by its name (`now`, `log`), a page of the topic as `page:<id>`. A page id may
 * well be `log` or `now` (an id is any lowercase word), so the two kinds never share a spelling: `page:` has a colon, no built-in name has.
 */

import { DATA_TAB_TYPE, type DataPageRead, parseDataPage } from './topic-data.ts';
import { parseTopicTab, type TopicTabId } from './topic-model.ts';

/** The part of a topic's tab these functions read: the daemon's own tab shape, nothing added. */
export interface PageTab {
  readonly id: string;
  readonly title: string;
  readonly type: string;
  readonly body: string;
}

/** `list` is the phone's list of pages (the "Pages" tab); it exists only while the topic has pages. */
export type TopicTabKey =
  | { readonly kind: 'built-in'; readonly id: TopicTabId }
  | { readonly kind: 'page'; readonly id: string }
  | { readonly kind: 'list' };

export const PAGES_ADDRESS = 'pages';

const PAGE_PREFIX = 'page:';

/** What the address carries for a page. */
export const pageAddress = (id: string): string => `${PAGE_PREFIX}${id}`;

/** What the address carries for a tab key. */
export const tabAddress = (key: TopicTabKey): string =>
  key.kind === 'page' ? pageAddress(key.id) : key.kind === 'list' ? PAGES_ADDRESS : key.id;

/** The tab an address names: a page that is there, a built-in tab, else Now (a page since removed is Now, never an empty tab). */
export const readTabAddress = (value: string | null, pages: readonly PageTab[]): TopicTabKey => {
  if (value?.startsWith(PAGE_PREFIX) === true) {
    const id = value.slice(PAGE_PREFIX.length);
    if (pages.some(page => page.id === id)) return { kind: 'page', id };
    return { kind: 'built-in', id: 'now' };
  }
  if (value === PAGES_ADDRESS && pages.length > 0) return { kind: 'list' };
  return { kind: 'built-in', id: parseTopicTab(value) };
};

/** One piece of a page's text: words for the prose renderer, or a view to draw in place. */
export type PagePiece =
  | { readonly kind: 'text'; readonly text: string; readonly line: number }
  | { readonly kind: 'view'; readonly id: string; readonly line: number };

const DIRECTIVE = /^:::view(?:[ \t]+(\S+(?:[ \t]+\S+)*))?[ \t]*$/u;
/** A line that opens a code block: three or more ` or ~, after an optional list marker. A ` fence has no ` in its info string (so ```npm test``` on one line opens nothing). */
const OPEN_FENCE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})([^\n]*)$/u;
const CLOSE_FENCE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/u;

/**
 * Cuts a page's text at its `:::view <id>` lines. A directive is a line of its own and never inside a code block (a fenced block is
 * left whole, so a page can SHOW the line). Text between directives is kept exactly as written. `id` is empty for `:::view` alone.
 */
export const splitViews = (text: string): readonly PagePiece[] => {
  const lines = text.replace(/\r\n?/gu, '\n').split('\n');
  const pieces: PagePiece[] = [];
  let pending: string[] = [];
  let pendingFrom = 1;
  let fence: { readonly char: string; readonly size: number } | undefined;
  const flush = (): void => {
    const joined = pending.join('\n');
    if (joined.trim() !== '') pieces.push({ kind: 'text', text: joined, line: pendingFrom });
    pending = [];
  };
  lines.forEach((line, index) => {
    let directive: RegExpExecArray | null = null;
    if (fence === undefined) {
      const opening = OPEN_FENCE.exec(line);
      const marks = opening?.[1] ?? '';
      if (opening !== null && !(marks.startsWith('`') && (opening[2] ?? '').includes('`')))
        fence = { char: marks.charAt(0), size: marks.length };
      else directive = DIRECTIVE.exec(line);
    } else {
      const closing = CLOSE_FENCE.exec(line);
      const marks = closing?.[1] ?? '';
      if (closing !== null && marks.charAt(0) === fence.char && marks.length >= fence.size) fence = undefined;
    }
    if (directive === null) {
      if (pending.length === 0) pendingFrom = index + 1;
      pending.push(line);
      return;
    }
    flush();
    pieces.push({ kind: 'view', id: directive[1] ?? '', line: index + 1 });
  });
  flush();
  return pieces;
};

export const hasViewLine = (text: string): boolean => splitViews(text).some(piece => piece.kind === 'view');

// ─── which page holds a view ─────────────────────────────────────────────────────────────────────────────────────────

/** The reads of data pages, kept by the text they were read from: reading is pure, so one read serves every redraw. A topic holds at most 24 pages. */
const reads = new Map<string, DataPageRead>();
const READS_KEPT = 48;
export const readDataPage = (body: string): DataPageRead => {
  const kept = reads.get(body);
  if (kept !== undefined) return kept;
  const read = parseDataPage(body);
  if (reads.size >= READS_KEPT) reads.delete(reads.keys().next().value as string);
  reads.set(body, read);
  return read;
};

export const isDataTab = (tab: PageTab): boolean => tab.type === DATA_TAB_TYPE;

export type ViewFound =
  | {
      readonly kind: 'found';
      readonly tab: PageTab;
      readonly read: Extract<DataPageRead, { ok: true }>;
      readonly index: number;
    }
  | { readonly kind: 'unknown'; readonly broken: readonly { readonly title: string; readonly sentence: string }[] }
  | { readonly kind: 'ambiguous'; readonly pages: readonly string[] };

/** The data page that declares view `id` in this topic. Two pages that declare it make it ambiguous: nothing is guessed. A page that cannot be read declares nothing, and is named when the view is not found (it may be the one that holds it). */
export const findView = (tabs: readonly PageTab[], id: string): ViewFound => {
  const holders: Extract<ViewFound, { kind: 'found' }>[] = [];
  const broken: { title: string; sentence: string }[] = [];
  for (const tab of tabs) {
    if (!isDataTab(tab)) continue;
    const read = readDataPage(tab.body);
    if (!read.ok) {
      broken.push({ title: tab.title, sentence: read.sentence });
      continue;
    }
    const index = read.views.findIndex(view => view.id === id);
    if (index !== -1) holders.push({ kind: 'found', tab, read, index });
  }
  if (holders.length === 0) return { kind: 'unknown', broken };
  if (holders.length > 1) return { kind: 'ambiguous', pages: holders.map(holder => holder.tab.title) };
  return holders[0] as Extract<ViewFound, { kind: 'found' }>;
};
