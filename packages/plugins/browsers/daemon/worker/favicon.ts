/**
 * A PAGE'S TAB ICON, AS THE WORKER MAY HAND IT ON (unified tabs, part 2).
 *
 * The page's own icon (its `<link rel="icon">`, else `/favicon.ico`) is NAMED by reading the page in a DevTools isolated world
 * (its scripts cannot reach the code that reads it; the page is only read and makes no request), and FETCHED by Chrome in a
 * throwaway context of its own (`adapters/favicon-fetch.ts`): no cookie, no referrer, the browser's own proxy, and nothing
 * the page's network record or observers can see. Whatever comes back is still a stranger's data, so it is never trusted:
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

const WHY: readonly FaviconWhy[] = ['none', 'too-large', 'unsupported', 'unavailable'];

/** The reading for the bytes an icon request returned: a typed `data:` URL rebuilt from checked bytes, or why not. Never throws. */
export function readingOfBytes(bytes: Uint8Array): FaviconReading {
  const checked = checkFavicon(bytes);
  return 'mime' in checked
    ? { favicon: `data:${checked.mime};base64,${Buffer.from(bytes).toString('base64')}` }
    : { faviconWhy: checked.why };
}

/** Where the page says its icon is (read from the page, so only its shape is believed): an `http(s):` or `data:` address of at most 2048 characters. */
export interface IconTarget {
  readonly href: string;
  /** The page named it (a `link rel=icon`), as opposed to the implicit `/favicon.ico`, which must stay on the document's origin. */
  readonly explicit: boolean;
}

const MAX_HREF_CHARS = 2048;

/** The target the page's locate answer names, or `undefined` when it is not exactly one. */
export function iconTargetOf(value: unknown): IconTarget | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { href, explicit } = value as { href?: unknown; explicit?: unknown };
  if (typeof href !== 'string' || href.length > MAX_HREF_CHARS || typeof explicit !== 'boolean') return undefined;
  try {
    const protocol = new URL(href).protocol;
    return protocol === 'http:' || protocol === 'https:' || protocol === 'data:' ? { href, explicit } : undefined;
  } catch {
    return undefined;
  }
}

const BASE64_DATA_ICON = /^data:[^,]*;base64,([A-Za-z0-9+/]*={0,2})$/iu;

/** The reading for an icon the page wrote into its link as a `data:` address: no request at all, and the same byte checks. */
export function dataIconReading(href: string): FaviconReading {
  const match = BASE64_DATA_ICON.exec(href);
  return match === null
    ? { faviconWhy: 'unsupported' }
    : readingOfBytes(Uint8Array.from(Buffer.from(match[1] ?? '', 'base64')));
}

/** The most requests one icon lookup may make: the address itself and four redirects. */
export const FAVICON_MAX_REQUESTS = 5;

const withoutFragment = (address: string): string => {
  const parsed = new URL(address);
  parsed.hash = '';
  return parsed.href;
};

/**
 * Whether the lookup may send request number `count` (1 is the first) to `address`. EVERY request is asked this before it
 * leaves, the first included: it must be the address the page named (a redirect cannot start elsewhere), over `http(s)`, and
 * within {@link FAVICON_MAX_REQUESTS}. An IMPLICIT `/favicon.ico` must also stay on the document's origin through every
 * redirect: only the page's own explicit link may be served from elsewhere.
 */
export function iconRequestAllowed(target: IconTarget, address: string, count: number): boolean {
  if (count < 1 || count > FAVICON_MAX_REQUESTS) return false;
  try {
    const url = new URL(address);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (count === 1) return withoutFragment(address) === withoutFragment(target.href);
    return target.explicit || url.origin === new URL(target.href).origin;
  } catch {
    return false;
  }
}

const DATA_URL = /^data:(image\/(?:png|x-icon|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * A `data:` URL the worker reported, kept only if it is exactly one {@link readingOfBytes} would have made: the bytes are
 * decoded and checked again and the URL is rebuilt, so the daemon never passes on a string it did not check itself.
 */
export function faviconUrlOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > FAVICON_MAX_URL_CHARS) return undefined;
  const match = DATA_URL.exec(value);
  if (match === null) return undefined;
  return readingOfBytes(Uint8Array.from(Buffer.from(match[2] ?? '', 'base64'))).favicon;
}

/** The reason the worker reported, when it is one of the four the viewer knows. */
export function faviconWhyOf(value: unknown): FaviconWhy | undefined {
  return WHY.find(item => item === value);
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
