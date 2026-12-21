import { BROWSER_MAX_FAVICON_BYTES } from '../../../contract/wire/browser.ts';

/**
 * The page-side half of the icon reader (see `../favicon.ts` and `./favicon-read.ts`). It lives with the worker's adapters
 * because it is the one place a clock is armed: the strings below run inside the PAGE (its own `setTimeout`), never as a
 * timer of the daemon or the worker.
 *
 * TWO FIXED EXPRESSIONS, run one after the other in the same isolated world. Nothing the page or a caller says is ever
 * spliced into either; the first leaves the one address it chose in the world's own global for the second to read.
 */

/**
 * FIRST, NO NETWORK: which address is the page's icon. An explicit `link rel=icon` is resolved against the document's base
 * (the page's own rule for its links); the IMPLICIT `/favicon.ico` is resolved against the document's own address and so can
 * only be on the document's own origin, whatever `<base>` the page declares. Answers `{ href }` or `{ why }`.
 */
export const FAVICON_LOCATE = `(() => {
  const link = document.querySelector('link[rel~="icon" i][href]');
  let href;
  try { href = new URL(link === null ? '/favicon.ico' : link.getAttribute('href'), link === null ? document.URL : document.baseURI).href; }
  catch { return { why: 'none' }; }
  if (href.length > 2048 || !/^(https?|data):/.test(href)) return { why: 'none' };
  self.__ferretryIcon = { href, explicit: link !== null };
  return { href };
})()`;

/**
 * SECOND, THE ONE REQUEST: fetches the address the first chose, with no cookies, no referrer and a short clock, reads at most
 * one byte past the limit, and answers `{ok, b64}` or `{ok:false, why}`.
 */
export const FAVICON_PROBE = `(async () => {
  const cap = ${BROWSER_MAX_FAVICON_BYTES};
  const chosen = self.__ferretryIcon;
  if (chosen === undefined) return { ok: false, why: 'unavailable' };
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 2500);
  const missing = chosen.explicit ? 'unavailable' : 'none';
  try {
    const reply = await fetch(chosen.href, { credentials: 'omit', cache: 'force-cache', redirect: 'follow', referrerPolicy: 'no-referrer', signal: stop.signal });
    if (!reply.ok || reply.body === null) return { ok: false, why: missing };
    if (Number(reply.headers.get('content-length')) > cap) { stop.abort(); return { ok: false, why: 'too-large' }; }
    const reader = reply.body.getReader();
    const parts = [];
    let total = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.length;
      if (total > cap) { stop.abort(); return { ok: false, why: 'too-large' }; }
      parts.push(next.value);
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const part of parts) { bytes.set(part, at); at += part.length; }
    let binary = '';
    for (let index = 0; index < bytes.length; index += 1024) binary += String.fromCharCode(...bytes.subarray(index, index + 1024));
    return { ok: true, b64: btoa(binary) };
  } catch { return { ok: false, why: missing }; }
  finally { clearTimeout(timer); }
})()`;
