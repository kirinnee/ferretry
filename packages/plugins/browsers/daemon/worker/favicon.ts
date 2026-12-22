/**
 * A PAGE'S TAB ICON, AS THE WORKER MAY HAND IT ON (unified tabs, part 2).
 *
 * The page's own icon (its `<link rel="icon">`, else `/favicon.ico`) is NAMED by reading the page in a DevTools isolated world
 * (its scripts cannot reach the code that reads it; the page is only read), and its picture is TAKEN FROM WHAT CHROME ALREADY
 * FETCHED for the page (`adapters/favicon-seen.ts`): the worker sends NO request of its own, so there is no destination, route,
 * proxy or window to get wrong. Whatever Chrome fetched is still a stranger's data, so it is never trusted: this file re-checks
 * every byte. What leaves is a `data:image/...;base64,` URL or a reason there is none; nothing else.
 *
 * WHAT A HOSTILE SITE CAN PUT HERE, and no more: one small raster image of its choosing (PNG, ICO, JPEG or WebP, at most
 * {@link FAVICON_MAX_BYTES} bytes and {@link FAVICON_MAX_EDGE} px a side), drawn at 16 px in an `<img>` in the viewer's tab.
 * It can look like another site's icon (it is a picture, so the address stays the only proof of whose page it is); it
 * cannot make the browser decode a huge image (the dimensions are read from the file's own header and refused past the edge
 * limit: a small file can still describe a 30000 px picture).
 *
 * AN SVG IS NEVER PASSED ON, ONLY A PICTURE OF IT. A vector file is a document with a parser of its own, so no SVG byte ever
 * leaves the worker and none is ever put into a document of ours. When no raster icon passes, an SVG (at most
 * {@link FAVICON_SVG_MAX_BYTES} bytes, taken from what Chrome fetched or from the page's own `data:image/svg+xml` link, and an SVG
 * only if BOTH its response type and its bytes say so) is drawn by Chrome in the page's own tab as an `<img>` onto a fixed
 * {@link FAVICON_DRAWN_EDGE} px canvas and read back as a PNG (`adapters/favicon-draw.ts`: an image is never scripted and loads
 * nothing). That PNG is a stranger's data like any other: it goes through the SAME {@link checkFavicon} and must be exactly
 * {@link FAVICON_DRAWN_EDGE} px square. Any failure is a reason, never an error. The page must not NOTICE the draw: where its own
 * content security policy (as Chrome itself reports it, {@link drawAllowedByStatus}) would refuse a `data:` image, or cannot be known, nothing
 * is drawn, since a refused image is an event the page can read and a report it can receive.
 */

import { BROWSER_MAX_FAVICON_BYTES, BROWSER_MAX_FAVICON_URL_CHARS } from '../../contract/wire/browser.ts';

/** The most bytes of icon taken, before base64. A 32 px PNG or a small ICO is 1-5 KB; a status carries one per tab. */
export const FAVICON_MAX_BYTES = BROWSER_MAX_FAVICON_BYTES;
/** The most bytes of SVG source taken to be drawn (the picture that comes out is still held to {@link FAVICON_MAX_BYTES}). */
export const FAVICON_SVG_MAX_BYTES = 32 * 1024;
/** The side of the square an SVG is drawn on, and so exactly the size its PNG must declare. */
export const FAVICON_DRAWN_EDGE = 32;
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

/** The longest an `http(s):` icon address may be. */
export const MAX_HREF_CHARS = 2048;
/** The longest a `data:` icon address may be: an SVG of {@link FAVICON_SVG_MAX_BYTES} bytes, percent-encoded at worst (3 characters a byte). */
export const MAX_DATA_HREF_CHARS = FAVICON_SVG_MAX_BYTES * 3 + 64;
const MAX_LINKS = 8;

const isAddress = (value: unknown): value is string => {
  // One character past the data: limit is kept (not more): it is how a too-long data: address says it is too large.
  if (typeof value !== 'string' || value.length > MAX_DATA_HREF_CHARS + 1) return false;
  try {
    const protocol = new URL(value).protocol;
    if (protocol === 'data:') return true;
    return (protocol === 'http:' || protocol === 'https:') && value.length <= MAX_HREF_CHARS;
  } catch {
    return false;
  }
};

/**
 * The icon addresses a page's locate answer names (its `link rel=icon`s, in the page's own order, at most eight, each an
 * `http(s):` or `data:` address), or `undefined` when the answer is not exactly that.
 */
export function iconLinksOf(value: unknown): readonly string[] | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { links } = value as { links?: unknown };
  return Array.isArray(links) ? links.filter(isAddress).slice(0, MAX_LINKS) : undefined;
}

/**
 * Whether EVERY policy lets the page load a `data:` image: its `img-src` (else `default-src`) names `data:` (`*` and `https:` do
 * not match it), or it limits neither. A policy that does not is never provoked: a blocked image is a `securitypolicyviolation` event
 * in the page and a report to its `report-uri`, and a report-only policy sends the report although the image loads.
 */
export function policiesAllowDataImages(policies: readonly string[]): boolean {
  return policies.every(policy => {
    const directives = new Map<string, readonly string[]>();
    for (const part of policy.split(';')) {
      const tokens = part.trim().split(/\s+/u);
      const name = (tokens[0] ?? '').toLowerCase();
      if (name !== '' && !directives.has(name))
        directives.set(
          name,
          tokens.slice(1).map(token => token.toLowerCase()),
        );
    }
    const images = directives.get('img-src') ?? directives.get('default-src');
    return images === undefined || images.includes('data:');
  });
}

/** The first Chrome major measured to list a document's policies in `Network.getSecurityIsolationStatus` (154, the test servers'; CI pins 156, `config/chrome-pin.json`). */
export const CSP_STATUS_MIN_MAJOR = 154;

/** The major of a Chrome version string such as "156.0.8078.47", or `undefined`. */
export function chromeMajorOf(version: unknown): number | undefined {
  const major = typeof version === 'string' ? /^(\d{1,4})\./u.exec(version)?.[1] : undefined;
  return major === undefined ? undefined : Number(major);
}

/**
 * Whether an SVG may be drawn NOW, from CHROME'S OWN answer to `Network.getSecurityIsolationStatus { frameId }` (asked right before the
 * draw): `status.csp` lists every policy in force on the document (header and `<meta>`, enforced and report-only, each already
 * split), so nothing is parsed from headers or markup here. A blocked image would be a `securitypolicyviolation` event and a report the page
 * can read, so the answer must be a clear yes: no `status`, a malformed list or a policy that does not let a `data:` image through is no.
 * An ABSENT `csp` means "no policy" only on a Chrome that answers the field (`chromeVersion` major at least {@link CSP_STATUS_MIN_MAJOR});
 * an older or unknown Chrome would leave it out whatever the page says, which must end in NO draw, never in one.
 */
export function drawAllowedByStatus(answer: unknown, chromeVersion: unknown): boolean {
  const status = (
    typeof answer === 'object' && answer !== null ? (answer as { status?: unknown }).status : undefined
  ) as { csp?: unknown } | undefined;
  if (typeof status !== 'object' || status === null) return false;
  if (status.csp === undefined) return (chromeMajorOf(chromeVersion) ?? 0) >= CSP_STATUS_MIN_MAJOR;
  if (!Array.isArray(status.csp) || status.csp.length > 64) return false;
  const directives = status.csp.map(item => (item as { effectiveDirectives?: unknown } | null)?.effectiveDirectives);
  return directives.every((item): item is string => typeof item === 'string') && policiesAllowDataImages(directives);
}

/** The page's implicit `/favicon.ico` address the locate answer names: one `http(s):` address, else `undefined`. */
export function implicitIconOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { implicit } = value as { implicit?: unknown };
  return isAddress(implicit) && !implicit.startsWith('data:') ? implicit : undefined;
}

const BASE64_PAYLOAD = /^[A-Za-z0-9+/]*={0,2}$/u;

/**
 * What a `data:` address the page wrote into its link holds, read without fetching anything: its bytes and declared type, or the
 * reading that ends it ("none" for an empty one such as `data:,`, which names no picture; "too-large" past
 * {@link FAVICON_SVG_MAX_BYTES}; "unsupported" for one that is not a well-formed base64 or percent-encoded body).
 */
function dataContent(href: string): { readonly bytes: Uint8Array; readonly mime: string } | FaviconReading {
  if (href.length > MAX_DATA_HREF_CHARS) return { faviconWhy: 'too-large' };
  const comma = href.indexOf(',');
  if (comma < 0) return { faviconWhy: 'unsupported' };
  const params = href
    .slice('data:'.length, comma)
    .split(';')
    .map(part => part.trim().toLowerCase());
  const payload = href.slice(comma + 1);
  if (payload === '') return { faviconWhy: 'none' };
  const mime = params[0]?.includes('/') === true ? params[0] : 'text/plain';
  let bytes: Uint8Array;
  if (params.at(-1) === 'base64') {
    if (!BASE64_PAYLOAD.test(payload)) return { faviconWhy: 'unsupported' };
    if (Math.floor((payload.length * 3) / 4) > FAVICON_SVG_MAX_BYTES) return { faviconWhy: 'too-large' };
    bytes = Uint8Array.from(Buffer.from(payload, 'base64'));
  } else {
    try {
      bytes = new TextEncoder().encode(decodeURIComponent(payload));
    } catch {
      return { faviconWhy: 'unsupported' };
    }
  }
  return bytes.length > FAVICON_SVG_MAX_BYTES ? { faviconWhy: 'too-large' } : { bytes, mime };
}

/** A page's icon reading as it crosses the worker boundary: `faviconWithheld` says the worker deliberately sent none (see {@link iconOfPage}). */
export type FaviconAnswer = FaviconReading & { readonly faviconWithheld?: true };

/**
 * What the worker says of a page's icon. A page whose context is PROTECTED (it received a native password or one-time code of
 * any length: the context-level decision that already withholds PDFs and downloads, `BrowserCapture.binaryHeld`) gets no icon at
 * all, however valid, because a checked picture is opaque attacker-chosen bytes that neither the worker's text masks nor the
 * daemon's redaction can judge. The decision crosses the worker boundary as `faviconWithheld`, so the daemon neither remembers nor
 * falls back to a remembered icon for that page. The reading is not even looked for then.
 */
export function iconOfPage(protectedContext: boolean, reading: () => FaviconReading): FaviconAnswer {
  return protectedContext ? { faviconWithheld: true } : reading();
}

/** What Chrome already fetched at one icon address, as the worker kept it. */
export interface SeenIcon {
  /** The body (at most {@link FAVICON_SVG_MAX_BYTES} bytes), or none when it was larger. */
  readonly bytes: Uint8Array;
  readonly tooLarge: boolean;
  /** The type Chrome reported for the response (no parameters, lower case), when it did. Only an SVG's needs it. */
  readonly mime?: string;
}

const SVG_PROLOG = /^(?:\s*(?:<\?xml[^>]*\?>|<!--(?:(?!-->)[\s\S])*-->|<!DOCTYPE[^>[]*>))*\s*<svg[\s/>]/u;

/**
 * Whether these bytes are an SVG to draw: the response type (or a `data:` address's own) says `image/svg+xml` AND the bytes are
 * UTF-8 text whose first element is `<svg` (after an XML declaration, comments or a plain DOCTYPE), never by an address. Anything
 * that declares an entity is no SVG here: a parser is asked to expand those.
 */
export function isSvgIcon(bytes: Uint8Array, mime: string | undefined): boolean {
  if (mime !== 'image/svg+xml' || bytes.length === 0 || bytes.length > FAVICON_SVG_MAX_BYTES) return false;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes).replace(/^\uFEFF/u, '');
    return SVG_PROLOG.test(text) && !text.includes('<!ENTITY');
  } catch {
    return false;
  }
}

const DRAWN_URL = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * The reading for what the page-side draw answered (`adapters/favicon-draw.ts`): a stranger's data like any other. A PNG data URL is
 * decoded, must declare exactly {@link FAVICON_DRAWN_EDGE} px a side, and then goes through the SAME {@link readingOfBytes} as any
 * icon (signature, size header, byte and edge limits); the URL is rebuilt from the checked bytes. Anything else is a reason.
 */
export function drawnReading(answer: unknown): FaviconReading {
  const { url, why } = (typeof answer === 'object' && answer !== null ? answer : {}) as {
    url?: unknown;
    why?: unknown;
  };
  if (typeof url !== 'string') return { faviconWhy: why === 'unsupported' ? 'unsupported' : 'unavailable' };
  const match = url.length > FAVICON_MAX_URL_CHARS ? null : DRAWN_URL.exec(url);
  if (match === null) return { faviconWhy: url.length > FAVICON_MAX_URL_CHARS ? 'too-large' : 'unavailable' };
  const bytes = Uint8Array.from(Buffer.from(match[1] ?? '', 'base64'));
  const size = pngSize(bytes);
  if (size?.[0] !== FAVICON_DRAWN_EDGE || size[1] !== FAVICON_DRAWN_EDGE) return { faviconWhy: 'unavailable' };
  return readingOfBytes(bytes);
}

/** Draws an SVG (`bytes`, already {@link isSvgIcon}) to a PNG reading in the page's own tab, or says why not. Never throws. */
export type DrawSvg = (bytes: Uint8Array) => Promise<FaviconReading>;

/**
 * The reading for a page that names the icon `links`. A raster picture Chrome already fetched whose bytes pass
 * {@link checkFavicon} is the first choice (links in the page's own order, then `implicit`). Only when none does is an SVG drawn
 * (`draw`, in the same order, stopping at the first that gives a picture), so a page's SVG is never drawn when a raster would do.
 * With no `draw` an SVG is "unsupported". Else the first refusal, else "none" when the page names no icon (an empty `data:,` link
 * included) and "unavailable" when it names some Chrome did not fetch (or fetched where this cannot see it: see
 * `adapters/favicon-seen.ts`). `implicit` (the page's own `/favicon.ico`) is tried after the links, and only counts when Chrome
 * fetched it. It never turns "none" into "unavailable".
 */
export async function pickIcon(
  links: readonly string[],
  seen: (href: string) => Promise<SeenIcon | undefined>,
  implicit?: string,
  draw?: DrawSvg,
): Promise<FaviconReading> {
  let why: FaviconWhy | undefined;
  let empty = 0;
  const note = (reason: FaviconWhy | undefined): void => {
    if (reason === 'none') empty += 1;
    else why ??= reason;
  };
  const vectors: Uint8Array[] = [];
  for (const href of implicit === undefined || links.includes(implicit) ? links : [...links, implicit]) {
    const found = href.startsWith('data:') ? dataContent(href) : await seen(href);
    if (found === undefined) continue;
    if (!('bytes' in found)) {
      note(found.faviconWhy);
      continue;
    }
    if ('tooLarge' in found && found.tooLarge) {
      note('too-large');
      continue;
    }
    if (isSvgIcon(found.bytes, found.mime)) {
      vectors.push(found.bytes);
      continue;
    }
    const reading = readingOfBytes(found.bytes);
    if (reading.favicon !== undefined) return reading;
    note(reading.faviconWhy);
  }
  for (const bytes of vectors) {
    const drawn = draw === undefined ? ({ faviconWhy: 'unsupported' } as const) : await draw(bytes);
    if (drawn.favicon !== undefined) return drawn;
    note(drawn.faviconWhy);
  }
  return { faviconWhy: why ?? (links.length - empty === 0 ? 'none' : 'unavailable') };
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

/** How long a missing or failed icon is left alone before the page is read again, once the page has been open a while. */
export const FAVICON_RETRY_MS = 60_000;
/** Chrome fetches a page's icon a moment after it loads, so a page's first {@link FAVICON_EARLY_WINDOW_MS} are read again this often. */
export const FAVICON_EARLY_RETRY_MS = 3_000;
export const FAVICON_EARLY_WINDOW_MS = 30_000;

/**
 * One page's icon, read in the BACKGROUND: a status never waits for it (a page that answers slowly must not slow a status),
 * so the first look answers nothing and the next status carries what was read. It is read again when the page's address
 * changes, or when there was no icon: every {@link FAVICON_EARLY_RETRY_MS} in the page's first {@link FAVICON_EARLY_WINDOW_MS}
 * (Chrome fetches the icon a moment after the load), then every {@link FAVICON_RETRY_MS}. A look sends no request, and
 * never runs twice at once.
 */
export class FaviconCache {
  #key = '';
  #first = 0;
  #at = 0;
  #reading: FaviconReading = {};
  #running = false;
  #stale = false;

  /** `changed` is told when a look ends with another reading than the one shown before it (an icon found, or the reason it is missing). */
  constructor(
    private readonly clock: () => number,
    private readonly changed?: () => void,
  ) {}

  /** Chrome has just finished fetching an icon: the next ask looks again, whatever the retry gap says. */
  expire(): void {
    this.#stale = true;
  }

  /**
   * What is known now for the page at `key` (its committed document and address together, so a reading made for one document
   * is never shown for another); starts a look with `read` when there is none or it is stale.
   */
  of(key: string, read: () => Promise<FaviconReading>): FaviconReading {
    const now = this.clock();
    const wait = now - this.#first < FAVICON_EARLY_WINDOW_MS ? FAVICON_EARLY_RETRY_MS : FAVICON_RETRY_MS;
    const fresh = this.#key === key && !this.#stale && (this.#reading.favicon !== undefined || now - this.#at < wait);
    if (!fresh && !this.#running) this.#look(key, read);
    return this.#key === key ? this.#reading : {};
  }

  #tell(): void {
    try {
      this.changed?.();
    } catch {
      // A wake-up only.
    }
  }

  #look(key: string, read: () => Promise<FaviconReading>): void {
    this.#running = true;
    this.#stale = false;
    if (this.#key !== key) this.#first = this.clock();
    this.#at = this.clock();
    read()
      .catch((): FaviconReading => ({ faviconWhy: 'unavailable' }))
      .then(reading => {
        const shown = this.#key === key ? this.#reading : {};
        const moved = shown.favicon !== reading.favicon || shown.faviconWhy !== reading.faviconWhy;
        this.#key = key;
        this.#reading = reading;
        this.#at = this.clock();
        this.#running = false;
        // An icon that finished while this look ran has asked for another: tell, even when this look found nothing new.
        if (moved || this.#stale) this.#tell();
      });
  }
}
