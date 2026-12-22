import { MAX_DATA_HREF_CHARS, MAX_HREF_CHARS } from '../favicon.ts';

/**
 * The page-side half of the icon reader (see `../favicon.ts`, `./favicon-read.ts` and `./favicon-seen.ts`): ONE fixed expression,
 * run in a DevTools isolated world of the page's main frame, that only READS the document. It makes no request of any kind
 * (the picture is never fetched by the worker: it is taken from what Chrome already fetched, `./favicon-seen.ts`) and nothing
 * the page or a caller says is ever spliced into it.
 *
 * Which addresses are the page's icon: every explicit `link rel=icon`, resolved against the document's base (the page's own rule
 * for its links), at most eight, fragments dropped. Answers `{ links, implicit }`: `implicit` is the document's own `/favicon.ico`
 * address, which `pickIcon` tries LAST and only when Chrome's own icon fetch for it was seen (a page that names none still reads as "none").
 */
export const FAVICON_LOCATE = `(() => {
  const clean = (value, base) => {
    try {
      const address = new URL(value, base);
      address.hash = '';
      const data = address.protocol === 'data:';
      const limit = data ? ${MAX_DATA_HREF_CHARS} : ${MAX_HREF_CHARS};
      // Too long a data: address is kept one character past the limit, so the worker can say "too large" and not "names none".
      if (address.href.length > limit) return data ? address.href.slice(0, limit + 1) : undefined;
      return /^(https?|data):/.test(address.href) ? address.href : undefined;
    } catch { return undefined; }
  };
  const anchors = [...document.querySelectorAll('link[rel~="icon" i][href]')].slice(0, 8);
  return {
    links: anchors.map(anchor => clean(anchor.getAttribute('href'), document.baseURI)).filter(href => href !== undefined),
    implicit: clean('/favicon.ico', document.location.href),
    // The document's own <meta> policies (a policy sent as a header is read from the response, ./favicon-seen.ts).
    policies: [...document.querySelectorAll('meta[http-equiv="content-security-policy" i][content]')].slice(0, 8).map(meta => meta.getAttribute('content')),
  };
})()`;
