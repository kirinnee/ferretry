/**
 * THE PAGES OF ONE DOCUMENT, PURE: the order they are read in, what a search on the device finds in them, and which page a link written in
 * one of them names (`[Rain](rain.md#how-we-know)`). No read, no DOM.
 */
import { headingWords } from '@ferretry/app';
import { everySignSeen } from '@ferretry/std';
import { headingLine } from '../../contract/index.ts';
import { diffSections } from './spec-sections.ts';

/** What this file needs of a page (`WorkDocumentPage` is one). */
export interface DocPage {
  readonly id: string;
  readonly title: string;
  readonly group?: string;
  /** Absent while it is still being read. */
  readonly markdown?: string;
}

export interface DocGroup<Page> {
  /** Absent for the pages that stand in no group. */
  readonly name: string | undefined;
  readonly pages: readonly Page[];
}

/** The pages under their groups, groups in the order they first appear. */
export const groupPages = <Page extends DocPage>(pages: readonly Page[]): readonly DocGroup<Page>[] =>
  [...new Set(pages.map(page => page.group))].map(name => ({
    name,
    pages: pages.filter(page => page.group === name),
  }));

/** The order of reading: the list from top to bottom, so "4 of 9" and Next say the same as the list does. */
export const readingOrder = <Page extends DocPage>(pages: readonly Page[]): readonly Page[] =>
  groupPages(pages).flatMap(group => group.pages);

// ─── a link from one page to another ───────────────────────────────────────────────────────────────────────────────────

const LINE_ENDS = /\r\n|\r|\n/u;
/** `rain.md`, `./rain.md`, `rain.dh.md`, each with a heading or none. A folder, a scheme, `..` or a leading slash is none of these. */
const PAGE_LINK = /^(?:\.\/)?([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)(?:\.dh)?\.md(?:#(.{0,200}))?$/su;

export interface PageTarget {
  readonly page: string;
  /** The heading to land on, as the link wrote it. */
  readonly heading?: string;
}

/** The page a relative link names, or `null` when it is not written as one or this document has no such page. */
export const pageOfLink = (href: string, pages: readonly DocPage[]): PageTarget | null => {
  const [, page, fragment] = PAGE_LINK.exec(href.trim()) ?? [];
  if (page === undefined || !pages.some(each => each.id === page)) return null;
  if (fragment === undefined || fragment.trim() === '') return { page };
  try {
    return { page, heading: decodeURIComponent(fragment).trim() };
  } catch {
    // Written with a stray percent sign: the heading is read as it stands.
    return { page, heading: fragment.trim() };
  }
};

/** What the address of a heading is written with; any other sign in it would be seen by nobody. */
const HEADING_ADDRESS = /^[\p{L}\p{M}\p{N}_ -]+$/u;

/**
 * Whether a link may stay a link in a text that is approved: every character of its address has to be known, because a link shows only its words. So
 * the page is one of this document, and the heading, when it names one, stands on that page. A page not read yet is not known.
 */
export const knownLink = (href: string, pages: readonly DocPage[]): boolean => {
  const target = pageOfLink(href, pages);
  if (target === null) return false;
  if (target.heading === undefined) return true;
  const asked = headingWords(target.heading);
  // A sign nobody sees can stand there percent-coded, and the words of a heading are compared without it.
  if (asked === '' || !HEADING_ADDRESS.test(target.heading) || everySignSeen(target.heading) !== target.heading)
    return false;
  const text = pages.find(page => page.id === target.page)?.markdown ?? '';
  return text.split(LINE_ENDS).some(line => {
    const heading = headingLine(line);
    return heading !== null && headingWords(plainLine(heading.words)) === asked;
  });
};

// ─── what changed since a page was read ───────────────────────────────────────────────────────────────────────────────

/** A heading of a page: its words, and which one of several with the same words. */
export interface PageHeading {
  readonly id: string;
  readonly nth: number;
}
/** A part of a page: from its heading to the next one. `null`: the page's top, the page's end. */
export interface PagePart {
  readonly from: PageHeading | null;
  readonly to: PageHeading | null;
}

/** The parts of `now` that are new or say something else than in `before`, neighbours as one. */
export const changedParts = (before: string, now: string): readonly PagePart[] => {
  const seen = new Map<string, number>();
  const sections = diffSections(before, now).sections.map(({ heading, change }) => {
    if (heading === '') return { from: null, change };
    const id = plainLine(heading);
    const nth = seen.get(headingWords(id)) ?? 0;
    seen.set(headingWords(id), nth + 1);
    return { from: { id, nth }, change };
  });
  const parts: PagePart[] = [];
  sections.forEach(({ from, change }, index) => {
    if (change === 'same') return;
    const to = sections[index + 1]?.from ?? null;
    const last = sections[index - 1]?.change === 'same' ? undefined : parts.pop();
    parts.push({ from: last === undefined ? from : last.from, to });
  });
  return parts;
};

// ─── search ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One place a search found: a page's name, or one line of a section of it. */
export interface PageHit {
  readonly page: string;
  readonly title: string;
  /** The heading the words stand under, and which one of several with the same words; absent for the page's top. */
  readonly heading?: { readonly id: string; readonly nth: number };
  /** The line, cut round the words found. Absent when only the page's name matched. */
  readonly line?: { readonly before: string; readonly found: string; readonly after: string };
}

/** The most places shown: past this a reader types another word instead of scrolling. */
export const MOST_HITS = 60;
const FENCE = /^\s*(`{3,}|~{3,})/u;
const BEFORE = 40;
const AFTER = 100;

/**
 * A line of Markdown as the reader sees it, near enough to recognise: links and pictures as their words, no marks of emphasis or lists. A link
 * is looked for only so far ({0,500}), and cells are cut apart rather than matched with their spaces: a line may be of any length.
 */
const plainLine = (line: string): string =>
  line
    .replace(/!?\[([^\]]{0,500})\]\([^)]{0,500}\)/gu, '$1')
    .replace(/^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])\s+)?/u, '')
    .replace(/\*\*|__|`/gu, '')
    .split('|')
    .map(cell => cell.trim())
    .join('  ')
    .trim();

const cut = (line: string, at: number, length: number): NonNullable<PageHit['line']> => {
  const before = line.slice(0, at);
  const after = line.slice(at + length);
  // A cut end begins or ends at a word.
  return {
    before: before.length <= BEFORE ? before : `…${before.slice(-BEFORE).replace(/^\S*\s/u, '')}`,
    found: line.slice(at, at + length),
    after: after.length <= AFTER ? after : `${after.slice(0, AFTER).replace(/\s\S*$/u, '')}…`,
  };
};

/** The places of one page: its name, then at most one line for each heading. */
const hitsOf = (page: DocPage, words: RegExp): readonly PageHit[] => {
  const at = { page: page.id, title: page.title };
  const hits: PageHit[] = [];
  if (words.test(page.title)) hits.push(at);
  const seen = new Map<string, number>();
  let heading: PageHit['heading'];
  let said = false;
  let fence: string | undefined;
  for (const raw of (page.markdown ?? '').split(LINE_ENDS)) {
    const mark = FENCE.exec(raw)?.[1];
    if (mark !== undefined && (fence === undefined || (mark.startsWith(fence) && raw.trim() === mark))) {
      fence = fence === undefined ? mark : undefined;
      continue;
    }
    const head = fence === undefined ? headingLine(raw)?.words : undefined;
    const line = plainLine(head ?? raw);
    if (head !== undefined) {
      const key = headingWords(line);
      const nth = seen.get(key) ?? 0;
      seen.set(key, nth + 1);
      // The page's own name as its first heading is the top of the page, not a place in it.
      heading = seen.size === 1 && nth === 0 && key === headingWords(page.title) ? undefined : { id: line, nth };
      said = heading === undefined && hits.length > 0;
      if (heading === undefined) continue;
    }
    if (said || line === '') continue;
    const found = words.exec(line);
    if (found === null) continue;
    said = true;
    hits.push({
      ...at,
      ...(heading === undefined ? {} : { heading }),
      line: cut(line, found.index, found[0].length),
    });
  }
  return hits;
};

/** Every place the words stand in, big and small letters alike, in the order of reading; pages not read yet give only their names. */
export const searchPages = (pages: readonly DocPage[], query: string): readonly PageHit[] => {
  const asked = query.trim().replace(/\s+/gu, ' ');
  if (asked === '') return [];
  const words = new RegExp(asked.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replaceAll(' ', '\\s+'), 'iu');
  const hits: PageHit[] = [];
  for (const page of readingOrder(pages)) {
    hits.push(...hitsOf(page, words));
    if (hits.length >= MOST_HITS) return hits.slice(0, MOST_HITS);
  }
  return hits;
};
