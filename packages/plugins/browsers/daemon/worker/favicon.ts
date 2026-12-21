/**
 * A PAGE'S TAB ICON, AS THE WORKER MAY HAND IT ON (unified tabs, part 2).
 *
 * The page's own icon (its `<link rel="icon">`, else `/favicon.ico`) is read from INSIDE the page's own session — the same
 * address rules, proxy and network as the page, cookies and referrer left off — in a DevTools isolated world, so the page's
 * scripts cannot reach the code that reads it. Whatever that code answers is still the PAGE's data, so it is never trusted:
 * this file re-checks every byte. What leaves is a `data:image/...;base64,` URL or a reason there is none; nothing else.
 *
 * WHAT A HOSTILE SITE CAN PUT HERE, and no more: one small raster image of its choosing (PNG, ICO, JPEG or WebP, at most
 * {@link FAVICON_MAX_BYTES} bytes and {@link FAVICON_MAX_EDGE} px a side), drawn at 16 px in an `<img>` in the viewer's tab.
 * It can look like another site's icon (it is a picture, so the address stays the only proof of whose page it is); it
 * cannot run anything (no SVG: an image in an `<img>` is never scripted, but a vector file is a document with a parser of
 * its own, so none is accepted) and it cannot make the browser decode a huge image (the dimensions are read from the
 * file's own header and refused past the edge limit: a small file can still describe a 30000 px picture).
 */

import { BROWSER_MAX_FAVICON_BYTES, BROWSER_MAX_FAVICON_URL_CHARS } from '../../contract/wire/browser.ts';

/** The most bytes of icon taken, before base64. A 32 px PNG or a small ICO is 1-5 KB; a status carries one per tab. */
export const FAVICON_MAX_BYTES = BROWSER_MAX_FAVICON_BYTES;
/** The widest or tallest an icon may declare itself, in pixels. */
export const FAVICON_MAX_EDGE = 256;
/** The longest the whole `data:` URL can be: its prefix and base64 of {@link FAVICON_MAX_BYTES}. */
export const FAVICON_MAX_URL_CHARS = BROWSER_MAX_FAVICON_URL_CHARS;

/** Why a tab has no icon of its own, in the words the viewer keys its tooltip on. */
export type FaviconWhy = 'none' | 'too-large' | 'unsupported' | 'unavailable';

/** What the worker reports for a page: the icon, or why not; either may be absent while the first look is still running. */
export interface FaviconReading {
  readonly favicon?: string;
  readonly faviconWhy?: FaviconWhy;
}

export type FaviconMime = 'image/png' | 'image/x-icon' | 'image/jpeg' | 'image/webp';

const within = (width: number, height: number): boolean =>
  width >= 1 && height >= 1 && width <= FAVICON_MAX_EDGE && height <= FAVICON_MAX_EDGE;

const u16 = (bytes: Uint8Array, at: number): number => (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
const u16be = (bytes: Uint8Array, at: number): number => ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
const u32be = (bytes: Uint8Array, at: number): number =>
  ((bytes[at] ?? 0) * 0x1000000 + ((bytes[at + 1] ?? 0) << 16) + ((bytes[at + 2] ?? 0) << 8) + (bytes[at + 3] ?? 0)) >>>
  0;
const startsWith = (bytes: Uint8Array, magic: readonly number[], at = 0): boolean =>
  magic.every((value, index) => bytes[at + index] === value);

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The size a PNG's own header declares; `undefined` when the header is not one. */
function pngSize(bytes: Uint8Array, at = 0): readonly [number, number] | undefined {
  if (!startsWith(bytes, PNG, at) || !startsWith(bytes, [0x49, 0x48, 0x44, 0x52], at + 12)) return undefined;
  return [u32be(bytes, at + 16), u32be(bytes, at + 20)];
}

/** The size of a JPEG, read from its first start-of-frame marker. */
function jpegSize(bytes: Uint8Array): readonly [number, number] | undefined {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const length = u16be(bytes, at + 2);
    const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (frame) return [u16be(bytes, at + 7), u16be(bytes, at + 5)];
    if (length < 2) return undefined;
    at += 2 + length;
  }
  return undefined;
}

/** The size of a WebP, from its VP8, VP8L or VP8X header. */
function webpSize(bytes: Uint8Array): readonly [number, number] | undefined {
  const chunk = String.fromCharCode(bytes[12] ?? 0, bytes[13] ?? 0, bytes[14] ?? 0, bytes[15] ?? 0);
  if (chunk === 'VP8X')
    return [
      1 + ((bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16)),
      1 + ((bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16)),
    ];
  if (chunk === 'VP8L' && bytes[20] === 0x2f) {
    const bits = (bytes[21] ?? 0) | ((bytes[22] ?? 0) << 8) | ((bytes[23] ?? 0) << 16) | ((bytes[24] ?? 0) << 24);
    return [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)];
  }
  if (chunk === 'VP8 ' && startsWith(bytes, [0x9d, 0x01, 0x2a], 23))
    return [u16(bytes, 26) & 0x3fff, u16(bytes, 28) & 0x3fff];
  return undefined;
}

/**
 * An ICO's directory, every entry checked: its declared size, and that its picture lies inside the file (a PNG inside it
 * must declare a size inside the limit too, since the browser decodes the picture, not the directory's claim).
 */
function icoOk(bytes: Uint8Array): boolean {
  const count = u16(bytes, 4);
  if (count < 1 || count > 32 || bytes.length < 6 + count * 16) return false;
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16;
    const width = bytes[entry] === 0 ? 256 : (bytes[entry] ?? 0);
    const height = bytes[entry + 1] === 0 ? 256 : (bytes[entry + 1] ?? 0);
    const size = u16(bytes, entry + 8) + u16(bytes, entry + 10) * 0x10000;
    const offset = u16(bytes, entry + 12) + u16(bytes, entry + 14) * 0x10000;
    if (!within(width, height) || size < 1 || offset < 6 + count * 16 || offset + size > bytes.length) return false;
    if (startsWith(bytes, PNG, offset)) {
      const inner = pngSize(bytes, offset);
      if (inner === undefined || !within(inner[0], inner[1])) return false;
    }
  }
  return true;
}

/**
 * What the bytes are, decided by the bytes alone (never by a header or a file name the page chose), or why they are not an
 * icon the viewer may draw: too large, or not a PNG, ICO, JPEG or WebP whose own header stays inside the limits.
 */
export function checkFavicon(bytes: Uint8Array): { readonly mime: FaviconMime } | { readonly why: FaviconWhy } {
  if (bytes.length === 0) return { why: 'unavailable' };
  if (bytes.length > FAVICON_MAX_BYTES) return { why: 'too-large' };
  const refused = { why: 'unsupported' as const };
  if (startsWith(bytes, PNG)) {
    const size = pngSize(bytes);
    return size !== undefined && within(size[0], size[1]) ? { mime: 'image/png' } : refused;
  }
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00])) return icoOk(bytes) ? { mime: 'image/x-icon' } : refused;
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    const size = jpegSize(bytes);
    return size !== undefined && within(size[0], size[1]) ? { mime: 'image/jpeg' } : refused;
  }
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    const size = webpSize(bytes);
    return size !== undefined && within(size[0], size[1]) ? { mime: 'image/webp' } : refused;
  }
  return refused;
}

/** What the page's probe answers, as the page wrote it: untrusted, so only its shape is believed after {@link readingOf}. */
export type FaviconProbeAnswer = unknown;

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const WHY: readonly FaviconWhy[] = ['none', 'too-large', 'unsupported', 'unavailable'];

/** The reading for what the probe answered; never throws, and never believes the page about size, type or shape. */
export function readingOf(answer: FaviconProbeAnswer): FaviconReading {
  if (typeof answer !== 'object' || answer === null) return { faviconWhy: 'unavailable' };
  const fields = answer as Record<string, unknown>;
  if (fields['ok'] !== true) {
    const why = WHY.find(item => item === fields['why']);
    return { faviconWhy: why ?? 'unavailable' };
  }
  const encoded = fields['b64'];
  if (typeof encoded !== 'string') return { faviconWhy: 'unavailable' };
  if (encoded.length > Math.ceil(FAVICON_MAX_BYTES / 3) * 4) return { faviconWhy: 'too-large' };
  if (!BASE64.test(encoded)) return { faviconWhy: 'unsupported' };
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(Buffer.from(encoded, 'base64'));
  } catch {
    return { faviconWhy: 'unavailable' };
  }
  const checked = checkFavicon(bytes);
  return 'mime' in checked
    ? { favicon: `data:${checked.mime};base64,${Buffer.from(bytes).toString('base64')}` }
    : { faviconWhy: checked.why };
}

/**
 * The expression the worker runs in an isolated world of the page, to read its icon. A FIXED string: nothing the page or a
 * caller says is ever spliced into it. It asks for the page's own `link rel=icon` (else `/favicon.ico`), with no cookies,
 * no referrer and a short clock, reads at most one byte past the limit, and answers `{ok, b64}` or `{ok:false, why}`.
 */
export const FAVICON_PROBE = `(async () => {
  const cap = ${FAVICON_MAX_BYTES};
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

const DATA_URL = /^data:(image\/(?:png|x-icon|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * A `data:` URL the worker reported, kept only if it is exactly one {@link readingOf} would have made: the bytes are
 * decoded and checked again and the URL is rebuilt, so the daemon never passes on a string it did not check itself.
 */
export function faviconUrlOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > FAVICON_MAX_URL_CHARS) return undefined;
  const match = DATA_URL.exec(value);
  if (match === null) return undefined;
  return readingOf({ ok: true, b64: match[2] }).favicon;
}

/** The reason the worker reported, when it is one of the four the viewer knows. */
export function faviconWhyOf(value: unknown): FaviconWhy | undefined {
  return WHY.find(item => item === value);
}

/** What the worker may ask of a page's DevTools session. */
export interface DevToolsPort {
  send(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown>;
}

const FAVICON_WORLD = 'ferretry-favicon';
const FRAME_WAIT_MS = 750;
const PROBE_WAIT_MS = 3500;

/**
 * Reads the page's own tab icon from a DevTools ISOLATED world of its main frame: the page's scripts share its document but
 * not its JavaScript objects, so they cannot swap what runs. The request is the page's own (its address rules, proxy and
 * network; no cookies, no referrer), and whatever comes back is the page's data, checked above before it is believed.
 * `wait` bounds each DevTools call, so a page that cannot answer cannot hold the worker.
 */
export async function readFaviconVia(
  cdp: DevToolsPort,
  wait: <T>(ms: number, work: Promise<T>) => Promise<T>,
): Promise<FaviconReading> {
  const tree = (await wait(FRAME_WAIT_MS, cdp.send('Page.getFrameTree', {}))) as {
    frameTree?: { frame?: { id?: unknown } };
  };
  const frameId = tree.frameTree?.frame?.id;
  if (typeof frameId !== 'string') return { faviconWhy: 'unavailable' };
  const world = (await wait(
    FRAME_WAIT_MS,
    cdp.send('Page.createIsolatedWorld', { frameId, worldName: FAVICON_WORLD }),
  )) as {
    executionContextId?: unknown;
  };
  if (typeof world.executionContextId !== 'number') return { faviconWhy: 'unavailable' };
  const answer = (await wait(
    PROBE_WAIT_MS,
    cdp.send('Runtime.evaluate', {
      contextId: world.executionContextId,
      expression: FAVICON_PROBE,
      awaitPromise: true,
      returnByValue: true,
    }),
  )) as { result?: { value?: unknown }; exceptionDetails?: unknown };
  return answer.exceptionDetails === undefined ? readingOf(answer.result?.value) : { faviconWhy: 'unavailable' };
}

/** How long a missing or failed icon is left alone before the page is asked again. */
export const FAVICON_RETRY_MS = 60_000;

/**
 * One page's icon, read in the BACKGROUND: a status never waits for it (a page that answers slowly must not slow a status),
 * so the first look answers nothing and the next status carries what was read. It is asked again only when the page's
 * address changes, or after {@link FAVICON_RETRY_MS} when there was no icon, and never twice at once, so a page that
 * changes its icon address on every look cannot make the worker fetch faster than that.
 */
export class FaviconCache {
  #key = '';
  #at = 0;
  #reading: FaviconReading = {};
  #running = false;

  constructor(
    private readonly clock: () => number,
    private readonly read: () => Promise<FaviconReading>,
  ) {}

  /** What is known now for the page at \`key\`; starts a look when there is none or it is stale. */
  of(key: string): FaviconReading {
    const fresh =
      this.#key === key && (this.#reading.favicon !== undefined || this.clock() - this.#at < FAVICON_RETRY_MS);
    if (!fresh && !this.#running) this.#look(key);
    return this.#key === key ? this.#reading : {};
  }

  #look(key: string): void {
    this.#running = true;
    this.#at = this.clock();
    this.read()
      .catch((): FaviconReading => ({ faviconWhy: 'unavailable' }))
      .then(reading => {
        this.#key = key;
        this.#reading = reading;
        this.#at = this.clock();
        this.#running = false;
      });
  }
}
