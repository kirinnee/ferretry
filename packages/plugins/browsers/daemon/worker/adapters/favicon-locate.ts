/**
 * The page-side half of the icon reader (see `../favicon.ts`, `./favicon-read.ts` and `./favicon-fetch.ts`): ONE fixed
 * expression, run in a DevTools isolated world of the page's main frame, that only READS the document. It makes no request
 * (the picture is fetched OUTSIDE the page, in a context of its own, by `./favicon-fetch.ts`) and nothing the page or a
 * caller says is ever spliced into it.
 *
 * Which address is the page's icon: an explicit `link rel=icon` is resolved against the document's base (the page's own rule
 * for its links); the IMPLICIT `/favicon.ico` is resolved against the document's own address and so can only start on the
 * document's own origin, whatever `<base>` the page declares. The fragment is dropped (a request never carries one).
 * Answers `{ href, explicit }` or `{ why }`.
 */
export const FAVICON_LOCATE = `(() => {
  const link = document.querySelector('link[rel~="icon" i][href]');
  let href;
  try {
    const address = new URL(link === null ? '/favicon.ico' : link.getAttribute('href'), link === null ? document.URL : document.baseURI);
    address.hash = '';
    href = address.href;
  } catch { return { why: 'none' }; }
  if (href.length > 2048 || !/^(https?|data):/.test(href)) return { why: 'none' };
  return { href, explicit: link !== null };
})()`;
