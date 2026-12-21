import { BROWSER_MAX_FAVICON_BYTES } from '../../../contract/wire/browser.ts';

/**
 * The page-side half of the icon reader (see `../favicon.ts`). It lives with the worker's adapters because it is the one place
 * a clock is armed: the string below runs inside the PAGE (its own `setTimeout`), never as a timer of the daemon or the worker.
 */
/**
 * The expression the worker runs in an isolated world of the page, to read its icon. A FIXED string: nothing the page or a
 * caller says is ever spliced into it. It asks for the page's own `link rel=icon` (else `/favicon.ico`), with no cookies,
 * no referrer and a short clock, reads at most one byte past the limit, and answers `{ok, b64}` or `{ok:false, why}`.
 */
export const FAVICON_PROBE = `(async () => {
  const cap = ${BROWSER_MAX_FAVICON_BYTES};
  const link = document.querySelector('link[rel~="icon" i][href]');
  let href;
  try { href = new URL(link === null ? '/favicon.ico' : link.getAttribute('href'), document.baseURI).href; }
  catch { return { ok: false, why: 'none' }; }
  if (!/^(https?|data):/.test(href)) return { ok: false, why: 'none' };
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 2500);
  const missing = link === null ? 'none' : 'unavailable';
  try {
    const reply = await fetch(href, { credentials: 'omit', cache: 'force-cache', redirect: 'follow', referrerPolicy: 'no-referrer', signal: stop.signal });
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
