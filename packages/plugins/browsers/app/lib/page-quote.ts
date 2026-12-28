/**
 * A PAGE IN THE BROWSER, AS A QUOTE. The page is a picture here (or a frame of another site), so no words of it can be marked: the quote is its
 * title under its reference and its address. Both are the website's own, so the line says that no order stands in them.
 *
 * THE ADDRESS GOES WITHOUT ITS QUERY AND FRAGMENT, and a long random part of its path is cut. Sign-in codes, invitations and reset links live there,
 * and a message is kept. A ferret that needs the whole address reads it from the page itself (`%browser:<name>`).
 */
import { type QuoteFrom, surfaceQuoteFrom } from '@ferretry/app';

/** A part of a path that reads as a code and not as words: a UUID, or a long run of letters AND digits. A title's words between dashes are short runs. */
const readsAsCode = (part: string): boolean =>
  /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/iu.test(part) ||
  part.split(/[-_.~]/u).some(run => run.length >= 16 && /\d/u.test(run) && /[a-z]/iu.test(run));

/** `https://example.com/a?…`: the address with what may be a secret left out; '' for a page with no address of the web. */
export const quotedAddress = (url: string): string => {
  if (!URL.canParse(url)) return '';
  const { protocol, host, search, hash, pathname: whole } = new URL(url);
  if (protocol !== 'https:' && protocol !== 'http:') return '';
  const pathname = whole
    .split('/')
    .map(part => (readsAsCode(part) ? '…' : part))
    .join('/');
  return `${protocol}//${host}${pathname}${search === '' && hash === '' ? '' : '?…'}`;
};

/** The page as a quote; nothing when it has neither a title nor an address (a blank page). */
export const pageQuote = (page: {
  /** Its name, else its id; absent for a page that is only a preview in this app. */
  readonly key?: string | undefined;
  readonly url: string;
  readonly title?: string | undefined;
}): { readonly text: string; readonly from: QuoteFrom } | undefined => {
  const address = quotedAddress(page.url);
  if (address === '') return undefined;
  const title = (page.title ?? '').replace(/\s+/gu, ' ').trim();
  // A page without a title is titled with its address by the browser, query and all: that is not repeated.
  const text = title === '' || title.includes(new URL(page.url).host) ? address : title;
  return { text, from: surfaceQuoteFrom('browser', page.key ?? '', address) };
};
