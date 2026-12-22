import { describe, expect, it } from 'bun:test';
import { FAVICON_LOCATE } from '../../../daemon/worker/adapters/favicon-locate.ts';
import {
  FAVICON_EARLY_RETRY_MS,
  FAVICON_EARLY_WINDOW_MS,
  FAVICON_MAX_BYTES,
  FAVICON_MAX_EDGE,
  FAVICON_MAX_URL_CHARS,
  FAVICON_RETRY_MS,
  type SeenIcon,
  checkFavicon,
  FAVICON_DRAWN_EDGE,
  FAVICON_SVG_MAX_BYTES,
  MAX_DATA_HREF_CHARS,
  drawnReading,
  faviconUrlOf,
  iconLinksOf,
  isSvgIcon,
  CSP_STATUS_MIN_MAJOR,
  chromeMajorOf,
  drawAllowedByStatus,
  pickIcon,
  policiesAllowDataImages,
  readingOfBytes,
} from '../../../daemon/worker/favicon.ts';

/** Hand-built headers: what the checker reads is the header, so a test needs the header and nothing else. */
const be32 = (value: number): number[] => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
const png = (width: number, height: number, extra = 0): Uint8Array =>
  Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0,
    0,
    0,
    13,
    0x49,
    0x48,
    0x44,
    0x52,
    ...be32(width),
    ...be32(height),
    8,
    6,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...new Array<number>(extra).fill(0),
  ]);
const ico = (edge: number, inner: Uint8Array): Uint8Array => {
  const offset = 6 + 16;
  const head = [
    0,
    0,
    1,
    0,
    1,
    0,
    edge,
    edge,
    0,
    0,
    1,
    0,
    32,
    0,
    inner.length & 255,
    (inner.length >> 8) & 255,
    0,
    0,
    offset,
    0,
    0,
    0,
  ];
  return Uint8Array.from([...head, ...inner]);
};
const jpeg = (width: number, height: number): Uint8Array =>
  Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0,
    4,
    0,
    0,
    0xff,
    0xc0,
    0,
    11,
    8,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    1,
    1,
    0x11,
    0,
  ]);
const webpX = (width: number, height: number): Uint8Array => {
  const w = width - 1;
  const h = height - 1;
  return Uint8Array.from([
    0x52,
    0x49,
    0x46,
    0x46,
    30,
    0,
    0,
    0,
    0x57,
    0x45,
    0x42,
    0x50,
    0x56,
    0x50,
    0x38,
    0x58,
    10,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    w & 255,
    (w >> 8) & 255,
    (w >> 16) & 255,
    h & 255,
    (h >> 8) & 255,
    (h >> 16) & 255,
  ]);
};
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

describe('what the worker lets through as a tab icon', () => {
  it('accepts a small PNG, ICO, JPEG and WebP and names each by its bytes', () => {
    expect(checkFavicon(png(32, 32))).toEqual({ mime: 'image/png' });
    expect(checkFavicon(ico(32, png(32, 32)))).toEqual({ mime: 'image/x-icon' });
    expect(checkFavicon(jpeg(48, 48))).toEqual({ mime: 'image/jpeg' });
    expect(checkFavicon(webpX(64, 64))).toEqual({ mime: 'image/webp' });
  });

  it('refuses SVG, GIF, HTML and anything it does not know, however the page labelled it', () => {
    const text = (value: string): Uint8Array => new TextEncoder().encode(value);
    expect(checkFavicon(text('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'))).toEqual({
      why: 'unsupported',
    });
    expect(checkFavicon(text('GIF89a\u0001\u0000\u0001\u0000'))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(text('<!doctype html><title>x</title>'))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(new Uint8Array(0))).toEqual({ why: 'unavailable' });
  });

  it('refuses a file over the byte limit, even a real image', () => {
    expect(checkFavicon(png(16, 16, FAVICON_MAX_BYTES))).toEqual({ why: 'too-large' });
    expect(checkFavicon(png(16, 16, FAVICON_MAX_BYTES - 33 - 1))).toEqual({ mime: 'image/png' });
  });

  it('refuses a small file that declares a huge picture (a decode bomb), for every type', () => {
    const big = FAVICON_MAX_EDGE + 1;
    expect(checkFavicon(png(30000, 30000))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(png(big, 16))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(png(0, 16))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(jpeg(30000, 30000))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(webpX(16384, 16384))).toEqual({ why: 'unsupported' });
    // An ICO whose directory says 32 px but whose PNG inside says otherwise is judged by the PNG.
    expect(checkFavicon(ico(32, png(30000, 30000)))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(ico(32, png(32, 32)))).toEqual({ mime: 'image/x-icon' });
  });

  it('refuses an ICO whose picture lies outside the file, or whose directory is empty or absurd', () => {
    const inner = png(16, 16);
    const bad = Uint8Array.from(ico(16, inner));
    bad[18] = 250; // the picture's offset points past the end
    expect(checkFavicon(bad)).toEqual({ why: 'unsupported' });
    expect(checkFavicon(Uint8Array.from([0, 0, 1, 0, 0, 0, 0, 0]))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(Uint8Array.from([0, 0, 1, 0, 200, 0, 0, 0]))).toEqual({ why: 'unsupported' });
  });
});

describe('the other picture layouts', () => {
  const riff = (chunk: string, body: number[]): Uint8Array =>
    Uint8Array.from([
      0x52,
      0x49,
      0x46,
      0x46,
      40,
      0,
      0,
      0,
      0x57,
      0x45,
      0x42,
      0x50,
      ...[...chunk].map(c => c.charCodeAt(0)),
      10,
      0,
      0,
      0,
      ...body,
    ]);

  it('reads a lossless and a lossy WebP’s own size, and refuses one it cannot read or that is too big', () => {
    const lossless = (w: number, h: number): Uint8Array => {
      const bits = (w - 1) | ((h - 1) << 14);
      return riff('VP8L', [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >>> 24) & 255]);
    };
    const lossy = (w: number, h: number): Uint8Array =>
      riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, w & 255, w >> 8, h & 255, h >> 8]);
    expect(checkFavicon(lossless(32, 32))).toEqual({ mime: 'image/webp' });
    expect(checkFavicon(lossless(1000, 1000))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(lossy(48, 48))).toEqual({ mime: 'image/webp' });
    expect(checkFavicon(lossy(5000, 5000))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(riff('ANIM', [0, 0, 0, 0]))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(riff('VP8L', [0x00, 0, 0, 0, 0]))).toEqual({ why: 'unsupported' });
  });

  it('walks a JPEG past filler and other segments to its frame header, and refuses one with none', () => {
    const filler = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 16, 0, 16, 1, 1, 0x11, 0,
    ]);
    expect(checkFavicon(filler)).toEqual({ mime: 'image/jpeg' });
    expect(
      checkFavicon(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xda, 0, 1, 1, 1, 1, 1, 1, 1])),
    ).toEqual({ why: 'unsupported' });
    expect(
      checkFavicon(Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88])),
    ).toEqual({ why: 'unsupported' });
    expect(checkFavicon(Uint8Array.from([0xff, 0xd8, 0xff]))).toEqual({ why: 'unsupported' });
  });
});

describe('what the worker believes of the bytes an icon request returned', () => {
  it('turns good bytes into a data: URL typed by the bytes, not by anything the server said', () => {
    const reading = readingOfBytes(png(16, 16));
    expect(reading.favicon).toStartWith('data:image/png;base64,');
    expect((reading.favicon ?? '').length).toBeLessThanOrEqual(FAVICON_MAX_URL_CHARS);
    expect(reading.faviconWhy).toBeUndefined();
  });

  it('gives a reason, never an icon, for every body that is not exactly good bytes', () => {
    expect(readingOfBytes(new Uint8Array())).toEqual({ faviconWhy: 'unavailable' });
    expect(readingOfBytes(new TextEncoder().encode('"><script>alert(1)</script>'))).toEqual({
      faviconWhy: 'unsupported',
    });
    expect(readingOfBytes(new Uint8Array(FAVICON_MAX_BYTES + 1))).toEqual({ faviconWhy: 'too-large' });
    expect(readingOfBytes(new TextEncoder().encode('<svg/>'))).toEqual({ faviconWhy: 'unsupported' });
  });

  it('re-checks a data: URL the worker reported, and rebuilds it from the bytes', () => {
    const good = `data:image/png;base64,${b64(png(16, 16))}`;
    expect(faviconUrlOf(good)).toBe(good);
    expect(faviconUrlOf(`data:image/png;base64,${b64(new TextEncoder().encode('<svg/>'))}`)).toBeUndefined();
    expect(faviconUrlOf('https://site.test/i.png')).toBeUndefined();
    expect(faviconUrlOf(42)).toBeUndefined();
    expect(faviconUrlOf(`data:image/png;base64,${'A'.repeat(FAVICON_MAX_URL_CHARS)}`)).toBeUndefined();
  });
});

describe('which bytes are an SVG to draw, and what the draw may hand back', () => {
  const text = (value: string): Uint8Array => new TextEncoder().encode(value);
  const SVG = 'image/svg+xml';

  it('needs the response type AND the bytes to say SVG, never an address', () => {
    const plain = text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8z"/></svg>');
    expect(isSvgIcon(plain, SVG)).toBe(true);
    for (const mime of [undefined, 'image/png', 'text/html', 'image/svg']) expect(isSvgIcon(plain, mime)).toBe(false);
    expect(isSvgIcon(png(16, 16), SVG)).toBe(false);
    expect(isSvgIcon(text('<!doctype html><svg></svg>'), SVG)).toBe(false);
    expect(isSvgIcon(text('<b><svg></svg></b>'), SVG)).toBe(false);
    expect(isSvgIcon(new Uint8Array(0), SVG)).toBe(false);
  });

  it('accepts an XML declaration, comments, a plain DOCTYPE and a BOM before the root, and nothing that declares an entity', () => {
    expect(isSvgIcon(text('\uFEFF<?xml version="1.0"?>\n<!-- a -->\n<!DOCTYPE svg>\n<svg/>'), SVG)).toBe(true);
    expect(isSvgIcon(text('<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>'), SVG)).toBe(false);
    expect(isSvgIcon(Uint8Array.from([0x3c, 0x73, 0x76, 0x67, 0x3e, 0xff, 0xfe]), SVG)).toBe(false);
  });

  it('refuses an SVG past 32 KiB', () => {
    const big = text(`<svg>${' '.repeat(FAVICON_SVG_MAX_BYTES)}</svg>`);
    expect(isSvgIcon(big, SVG)).toBe(false);
  });

  it('keeps a drawn picture only if it is a PNG of exactly 32 x 32 that passes the same byte checks', () => {
    const url = (bytes: Uint8Array): string => `data:image/png;base64,${b64(bytes)}`;
    expect(drawnReading({ url: url(png(32, 32)) })).toEqual({ favicon: url(png(32, 32)) });
    expect(FAVICON_DRAWN_EDGE).toBe(32);
    for (const wrong of [png(16, 16), png(32, 31), png(256, 256), new TextEncoder().encode('<svg/>')])
      expect(drawnReading({ url: url(wrong) })).toEqual({ faviconWhy: 'unavailable' });
    expect(drawnReading({ url: url(png(32, 32, FAVICON_MAX_BYTES)) })).toEqual({ faviconWhy: 'too-large' });
    expect(drawnReading({ url: `data:image/svg+xml;base64,${b64(png(32, 32))}` })).toEqual({
      faviconWhy: 'unavailable',
    });
    expect(drawnReading({ url: `data:image/png;base64,${'A'.repeat(FAVICON_MAX_URL_CHARS)}` })).toEqual({
      faviconWhy: 'too-large',
    });
    expect(drawnReading({ why: 'unsupported' })).toEqual({ faviconWhy: 'unsupported' });
    for (const odd of [{ why: 'none' }, { url: 7 }, 'x', null, undefined])
      expect(drawnReading(odd)).toEqual({ faviconWhy: 'unavailable' });
  });
});

describe('which addresses the page names, and which picture is taken from what Chrome fetched', () => {
  const seenOf = (table: Record<string, SeenIcon>) => async (href: string) => table[href];
  const good = (extra: Partial<SeenIcon> = {}): SeenIcon => ({ bytes: png(16, 16), tooLarge: false, ...extra });

  it('believes a locate answer only if it is exactly a list of icon links, keeping the http(s) and data addresses', async () => {
    expect(iconLinksOf({ links: ['https://site.test/a.png'] })).toEqual(['https://site.test/a.png']);
    expect(
      iconLinksOf({ links: ['javascript:alert(1)', 42, 'file:///etc/passwd', 'nope', 'https://site.test/b.png'] }),
    ).toEqual(['https://site.test/b.png']);
    expect(iconLinksOf({ links: [`https://site.test/${'a'.repeat(2100)}`] })).toEqual([]);
    expect(iconLinksOf({ links: Array.from({ length: 20 }, (_, n) => `https://site.test/${n}.png`) })).toHaveLength(8);
    for (const bad of [undefined, null, 'https://site.test/', { links: 'no' }, { why: 'none' }])
      expect(iconLinksOf(bad)).toBeUndefined();
  });

  it('takes the first listed picture that passes the byte checks, in the page’s own order', async () => {
    const table = {
      'https://site.test/a.svg': good({ bytes: new TextEncoder().encode('<svg/>') }),
      'https://site.test/b.png': good(),
    };
    const both = await pickIcon(['https://site.test/a.svg', 'https://site.test/b.png'], seenOf(table));
    expect(both.favicon).toStartWith('data:image/png;base64,');
    expect(await pickIcon(['https://site.test/a.svg'], seenOf(table))).toEqual({ faviconWhy: 'unsupported' });
  });

  it('reads a data: link itself, and gives a reason for one it cannot use', async () => {
    const own = await pickIcon([`data:image/png;base64,${b64(png(16, 16))}`], seenOf({}));
    expect(own.favicon).toBeDefined();
    expect(await pickIcon(['data:image/svg+xml,%3Csvg/%3E'], seenOf({}))).toEqual({ faviconWhy: 'unsupported' });
  });

  it('says why when Chrome fetched nothing usable: "none" for a page that names no icon, "unavailable" for one that names one', async () => {
    expect(await pickIcon([], seenOf({}))).toEqual({ faviconWhy: 'none' });
    expect(await pickIcon(['https://site.test/a.png'], seenOf({}))).toEqual({ faviconWhy: 'unavailable' });
    const large = seenOf({ 'https://site.test/a.png': good({ tooLarge: true }) });
    expect(await pickIcon(['https://site.test/a.png'], large)).toEqual({ faviconWhy: 'too-large' });
  });

  it('falls back to the implicit /favicon.ico only when Chrome fetched it, after every link, and never turns "none" into "unavailable"', async () => {
    const implicit = 'https://site.test/favicon.ico';
    const svg = new TextEncoder().encode('<svg/>');
    const table = { 'https://site.test/a.svg': good({ bytes: svg }), [implicit]: good() };
    expect((await pickIcon(['https://site.test/a.svg'], seenOf(table), implicit)).favicon).toStartWith(
      'data:image/png;base64,',
    );
    expect((await pickIcon([], seenOf(table), implicit)).favicon).toStartWith('data:image/png;base64,');
    expect(
      await pickIcon(
        ['https://site.test/a.svg'],
        seenOf({ 'https://site.test/a.svg': good({ bytes: svg }) }),
        implicit,
      ),
    ).toEqual({ faviconWhy: 'unsupported' });
    expect(await pickIcon([], seenOf({}), implicit)).toEqual({ faviconWhy: 'none' });
    expect(await pickIcon(['https://site.test/a.png'], seenOf({}), implicit)).toEqual({ faviconWhy: 'unavailable' });
  });
});

describe('an SVG icon is drawn only when no raster passes', () => {
  const text = (value: string): Uint8Array => new TextEncoder().encode(value);
  const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"/>';
  const svgSeen = (extra: Partial<SeenIcon> = {}): SeenIcon => ({
    bytes: text(SVG_TEXT),
    tooLarge: false,
    mime: 'image/svg+xml',
    ...extra,
  });
  const seenOf = (table: Record<string, SeenIcon>) => async (href: string) => table[href];
  const drawn = { favicon: 'data:image/png;base64,DRAWN' };
  /** A draw that records the SVG text it was handed, and answers `answer`. */
  const drawing = (answer: { favicon?: string; faviconWhy?: 'unsupported' | 'unavailable' | 'too-large' } = drawn) => {
    const asked: string[] = [];
    return {
      asked,
      draw: async (bytes: Uint8Array) => {
        asked.push(new TextDecoder().decode(bytes));
        return answer;
      },
    };
  };
  const A = 'https://site.test/a.svg';
  const B = 'https://site.test/b.svg';
  const R = 'https://site.test/r.png';

  it('draws the SVG Chrome fetched, handing over exactly its bytes', async () => {
    const { asked, draw } = drawing();
    expect(await pickIcon([A], seenOf({ [A]: svgSeen() }), undefined, draw)).toEqual(drawn);
    expect(asked).toEqual([SVG_TEXT]);
  });

  it('never draws when a raster passes, wherever it is: a later link or the implicit /favicon.ico', async () => {
    const { asked, draw } = drawing();
    const raster = { bytes: png(16, 16), tooLarge: false };
    expect((await pickIcon([A, R], seenOf({ [A]: svgSeen(), [R]: raster }), undefined, draw)).favicon).toStartWith(
      'data:image/png;base64,iVBOR',
    );
    const implicit = 'https://site.test/favicon.ico';
    expect((await pickIcon([A], seenOf({ [A]: svgSeen(), [implicit]: raster }), implicit, draw)).favicon).toStartWith(
      'data:image/png;base64,iVBOR',
    );
    expect(asked).toEqual([]);
  });

  it('falls to the next SVG when a draw fails, draws each once, and ends with the first reason when none draws', async () => {
    const answers = [{ faviconWhy: 'unsupported' as const }, drawn];
    const asked: string[] = [];
    const draw = async (bytes: Uint8Array) => {
      asked.push(new TextDecoder().decode(bytes));
      return answers.shift() ?? { faviconWhy: 'unavailable' as const };
    };
    const table = { [A]: svgSeen({ bytes: text('<svg id="a"/>') }), [B]: svgSeen({ bytes: text('<svg id="b"/>') }) };
    expect(await pickIcon([A, B], seenOf(table), undefined, draw)).toEqual(drawn);
    expect(asked).toEqual(['<svg id="a"/>', '<svg id="b"/>']);
    const failing = drawing({ faviconWhy: 'unavailable' });
    expect(await pickIcon([A, B], seenOf(table), undefined, failing.draw)).toEqual({ faviconWhy: 'unavailable' });
    expect(failing.asked).toHaveLength(2);
  });

  it('says unsupported without a draw, and refuses a response whose type or bytes do not both say SVG', async () => {
    expect(await pickIcon([A], seenOf({ [A]: svgSeen() }))).toEqual({ faviconWhy: 'unsupported' });
    const { asked, draw } = drawing();
    for (const odd of [svgSeen({ mime: 'image/png' }), svgSeen({ mime: undefined }), svgSeen({ bytes: text('<b>') })])
      expect(await pickIcon([A], seenOf({ [A]: odd }), undefined, draw)).toEqual({ faviconWhy: 'unsupported' });
    // The bytes decide a raster whatever the type says: a PNG labelled SVG is a PNG, and is never drawn.
    const labelled = await pickIcon([A], seenOf({ [A]: svgSeen({ bytes: png(16, 16) }) }), undefined, draw);
    expect(labelled.favicon).toStartWith('data:image/png;base64,iVBOR');
    expect(asked).toEqual([]);
  });

  it('says too-large for an SVG Chrome fetched over the cap, without drawing', async () => {
    const { asked, draw } = drawing();
    expect(
      await pickIcon([A], seenOf({ [A]: svgSeen({ bytes: new Uint8Array(), tooLarge: true }) }), undefined, draw),
    ).toEqual({
      faviconWhy: 'too-large',
    });
    expect(asked).toEqual([]);
  });

  it('reads the page’s own data:image/svg+xml link, base64 or percent-encoded, and draws it', async () => {
    const { asked, draw } = drawing();
    const links = [
      `data:image/svg+xml;base64,${b64(text(SVG_TEXT))}`,
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(SVG_TEXT)}`,
    ];
    for (const link of links) expect(await pickIcon([link], seenOf({}), undefined, draw)).toEqual(drawn);
    expect(asked).toEqual([SVG_TEXT, SVG_TEXT]);
  });

  it('refuses a data: link that is over the cap, not well formed, or an SVG by its address alone', async () => {
    const { asked, draw } = drawing();
    const pick = async (link: string) => await pickIcon([link], seenOf({}), undefined, draw);
    const big = `<svg>${' '.repeat(FAVICON_SVG_MAX_BYTES)}</svg>`;
    expect(await pick(`data:image/svg+xml;base64,${b64(text(big))}`)).toEqual({ faviconWhy: 'too-large' });
    expect(await pick(`data:image/svg+xml,${encodeURIComponent(big)}`)).toEqual({ faviconWhy: 'too-large' });
    expect(await pick('data:image/svg+xml;base64,@@@')).toEqual({ faviconWhy: 'unsupported' });
    expect(await pick('data:image/svg+xml,%E0%A4%A')).toEqual({ faviconWhy: 'unsupported' });
    expect(await pick('data:image/svg')).toEqual({ faviconWhy: 'unsupported' });
    expect(await pick(`data:text/plain,${encodeURIComponent(SVG_TEXT)}`)).toEqual({ faviconWhy: 'unsupported' });
    expect(await pick(`data:image/png;base64,${b64(text(SVG_TEXT))}`)).toEqual({ faviconWhy: 'unsupported' });
    expect(asked).toEqual([]);
  });

  it('reads a raster data: link, and says none (not unsupported) for an empty one such as data:,', async () => {
    expect((await pickIcon([`data:image/png;base64,${b64(png(16, 16))}`], seenOf({}))).favicon).toBeDefined();
    expect(await pickIcon(['data:,'], seenOf({}))).toEqual({ faviconWhy: 'none' });
    expect(await pickIcon(['data:image/png;base64,'], seenOf({}))).toEqual({ faviconWhy: 'none' });
    expect(await pickIcon(['data:,', A], seenOf({}))).toEqual({ faviconWhy: 'unavailable' });
    expect(await pickIcon(['data:,', R], seenOf({ [R]: { bytes: text('x'), tooLarge: false } }))).toEqual({
      faviconWhy: 'unsupported',
    });
  });

  it('says too-large (not none) for a data: address over the limit, which the locate answer keeps one character past it', async () => {
    const over = `data:image/svg+xml,${'a'.repeat(MAX_DATA_HREF_CHARS)}`.slice(0, MAX_DATA_HREF_CHARS + 1);
    expect(iconLinksOf({ links: [over, `${over}a`] })).toEqual([over]);
    expect(await pickIcon([over], seenOf({}), undefined, drawing().draw)).toEqual({ faviconWhy: 'too-large' });
  });

  it('lets a page name an SVG of 32 KiB as a data: address, and no longer http address than before', () => {
    expect(MAX_DATA_HREF_CHARS).toBeGreaterThan(FAVICON_SVG_MAX_BYTES * 3);
    const long = `data:image/svg+xml,${'a'.repeat(30_000)}`;
    expect(iconLinksOf({ links: [long] })).toEqual([long]);
    expect(iconLinksOf({ links: [`data:,${'a'.repeat(MAX_DATA_HREF_CHARS)}`] })).toEqual([]);
  });
});

describe('when a page’s own policy would turn the draw into an event or a report the page can read', () => {
  const allowed = (...policies: string[]): boolean => policiesAllowDataImages(policies);

  it('draws only where every policy lets a data: image through (img-src, else default-src; * and https: do not match data:)', () => {
    expect(allowed()).toBe(true);
    expect(allowed("script-src 'self'", 'frame-ancestors *')).toBe(true);
    expect(allowed("img-src 'self' data:")).toBe(true);
    expect(allowed("default-src 'self' DATA:")).toBe(true);
    expect(allowed("default-src 'none'; img-src data:")).toBe(true);
    for (const blocking of [
      "img-src 'self'",
      'img-src *',
      'img-src https: http:',
      "img-src 'none'",
      "default-src 'self'",
      'default-src *',
      "default-src data:; img-src 'self'",
      "img-src 'self'; img-src data:",
      'img-src',
    ])
      expect(allowed(blocking)).toBe(false);
  });

  it('needs every policy, a report-only one included (it reports although the image loads)', () => {
    expect(allowed('img-src data:', "img-src 'self'")).toBe(false);
    expect(allowed('img-src data:', 'img-src data: https:')).toBe(true);
  });

  it('asks Chrome (Network.getSecurityIsolationStatus) and never parses a header or a tag: a missing or odd answer is no draw', () => {
    const status = (csp?: unknown, version: unknown = '156.0.8078.47') =>
      drawAllowedByStatus({ status: { csp } }, version);
    const policy = (effectiveDirectives: string) => ({ effectiveDirectives, isEnforced: true, source: 'HTTP' });
    expect(status([])).toBe(true);
    expect(status([policy("img-src 'self' data:")])).toBe(true);
    expect(status([policy("img-src 'self'")])).toBe(false);
    // Every policy Chrome lists counts, enforced or report-only, from a header or a <meta> (it has split them already).
    expect(status([policy('script-src *'), policy("img-src 'self'")])).toBe(false);
    expect(status([policy('img-src data:'), policy("default-src 'self'")])).toBe(false);
    for (const odd of [
      'x',
      {},
      [null],
      [{}],
      [{ effectiveDirectives: 7 }],
      new Array(65).fill(policy('img-src data:')),
    ])
      expect(status(odd)).toBe(false);
    for (const none of [undefined, null, 'x', {}, { status: null }, { status: 'x' }])
      expect(drawAllowedByStatus(none, '156.0.1.1')).toBe(false);
  });

  it('tells a Chrome that has no policy from one that does not say: an absent csp draws only on a Chrome measured to answer it', () => {
    expect(CSP_STATUS_MIN_MAJOR).toBe(154);
    expect(drawAllowedByStatus({ status: {} }, '154.0.8037.57')).toBe(true);
    expect(drawAllowedByStatus({ status: {} }, '156.0.8078.47')).toBe(true);
    for (const old of ['153.0.1.1', '92.0.1.1', 'HeadlessChrome', '', undefined, 154])
      expect(drawAllowedByStatus({ status: {} }, old)).toBe(false);
    // A Chrome that lists policies is believed whatever its version.
    expect(drawAllowedByStatus({ status: { csp: [{ effectiveDirectives: "img-src 'self'" }] } }, undefined)).toBe(
      false,
    );
    expect(chromeMajorOf('154.0.8037.57')).toBe(154);
    expect(chromeMajorOf('x154.0')).toBeUndefined();
  });
});

describe('what the worker says of a page whose context holds a sensitive value', () => {
  it('is a withheld flag and no reading at all, and the reading is not even looked for', async () => {
    const { iconOfPage } = await import('../../../daemon/worker/favicon.ts');
    let looked = 0;
    const reading = () => {
      looked += 1;
      return { favicon: 'data:image/png;base64,AAAA' };
    };
    expect(iconOfPage(true, reading)).toEqual({ faviconWithheld: true });
    expect(looked).toBe(0);
    expect(iconOfPage(false, reading)).toEqual({ favicon: 'data:image/png;base64,AAAA' });
    expect(looked).toBe(1);
  });
});

describe('the expression the worker runs inside the page', () => {
  it('resolves each explicit icon link on the document’s base, and names the implicit address on the document’s own address', () => {
    expect(FAVICON_LOCATE).toContain('document.baseURI');
    expect(FAVICON_LOCATE).toContain("clean('/favicon.ico', document.location.href)");
    expect(FAVICON_LOCATE).not.toContain('${');
  });

  it('only reads: it makes no request of any kind', () => {
    for (const request of ['fetch(', 'XMLHttpRequest', 'new Image', 'sendBeacon', 'WebSocket', 'setTimeout', 'import('])
      expect(FAVICON_LOCATE).not.toContain(request);
  });
});

describe('the background look at a page’s icon', () => {
  const settle = async (): Promise<void> => {
    for (let n = 0; n < 5; n += 1) await Promise.resolve();
  };
  const A = 'L1\nhttps://a.test/';

  it('looks again soon in a page’s first moments (Chrome fetches the icon a moment after the load), then once a minute', async () => {
    const { FaviconCache } = await import('../../../daemon/worker/favicon.ts');
    let now = 0;
    let looks = 0;
    const cache = new FaviconCache(() => now);
    const read = async (): Promise<{ faviconWhy?: 'unavailable'; favicon?: string }> => {
      looks += 1;
      return looks < 3 ? { faviconWhy: 'unavailable' } : { favicon: 'data:image/png;base64,AAAA' };
    };
    cache.of(A, read);
    await settle();
    now = FAVICON_EARLY_RETRY_MS - 1;
    cache.of(A, read);
    expect(looks).toBe(1);
    now = FAVICON_EARLY_RETRY_MS + 1;
    cache.of(A, read);
    await settle();
    now += FAVICON_EARLY_RETRY_MS + 1;
    expect(cache.of(A, read)).toEqual({ faviconWhy: 'unavailable' });
    await settle();
    expect(cache.of(A, read)).toEqual({ favicon: 'data:image/png;base64,AAAA' });
    // An icon found is kept: no further look.
    now += 10 * FAVICON_RETRY_MS;
    cache.of(A, read);
    expect(looks).toBe(3);
  });

  it('says so when a look ends with another icon (or reason) than the one shown, and not when it ends the same', async () => {
    const { FaviconCache } = await import('../../../daemon/worker/favicon.ts');
    let now = 0;
    let told = 0;
    const answers: { faviconWhy?: 'unavailable'; favicon?: string }[] = [
      { faviconWhy: 'unavailable' },
      { faviconWhy: 'unavailable' },
      { favicon: 'data:image/png;base64,AAAA' },
    ];
    const cache = new FaviconCache(
      () => now,
      () => {
        told += 1;
      },
    );
    const read = async (): Promise<{ faviconWhy?: 'unavailable'; favicon?: string }> => answers.shift() ?? {};
    cache.of(A, read);
    await settle();
    // The first look shows a reason where nothing was shown: that is news.
    expect(told).toBe(1);
    now += FAVICON_EARLY_RETRY_MS + 1;
    cache.of(A, read);
    await settle();
    expect(told).toBe(1);
    now += FAVICON_EARLY_RETRY_MS + 1;
    cache.of(A, read);
    await settle();
    expect(told).toBe(2);
  });

  it('tells when an icon finished during a look that found nothing new, so that wake-up is not lost', async () => {
    const { FaviconCache } = await import('../../../daemon/worker/favicon.ts');
    let told = 0;
    const cache = new FaviconCache(
      () => 0,
      () => {
        told += 1;
      },
    );
    let finish: (reading: { faviconWhy: 'unavailable' }) => void = () => undefined;
    const read = () =>
      new Promise<{ faviconWhy: 'unavailable' }>(resolve => {
        finish = resolve;
      });
    cache.of(A, read);
    cache.expire();
    finish({ faviconWhy: 'unavailable' });
    await settle();
    // The reading shown went from nothing to a reason (one tell); a second look that ends the same, with an expiry during it, tells again.
    expect(told).toBe(1);
    cache.of(A, read);
    cache.expire();
    finish({ faviconWhy: 'unavailable' });
    await settle();
    expect(told).toBe(2);
  });

  it('looks again at once when Chrome has just fetched an icon, whatever the gap since the last look', async () => {
    const { FaviconCache } = await import('../../../daemon/worker/favicon.ts');
    let looks = 0;
    const cache = new FaviconCache(() => 0);
    const read = async (): Promise<{ faviconWhy: 'unavailable' }> => {
      looks += 1;
      return { faviconWhy: 'unavailable' };
    };
    cache.of(A, read);
    await settle();
    cache.of(A, read);
    expect(looks).toBe(1);
    cache.expire();
    cache.of(A, read);
    expect(looks).toBe(2);
    // One look per expiry: the next ask is back to the gap.
    await settle();
    cache.of(A, read);
    expect(looks).toBe(2);
  });

  it('after the first moments a page with no icon is looked at once a minute, not every few seconds', async () => {
    const { FaviconCache } = await import('../../../daemon/worker/favicon.ts');
    let now = 0;
    let looks = 0;
    const cache = new FaviconCache(() => now);
    const read = async (): Promise<{ faviconWhy: 'unavailable' }> => {
      looks += 1;
      return { faviconWhy: 'unavailable' };
    };
    cache.of(A, read);
    await settle();
    now = FAVICON_EARLY_WINDOW_MS + 1;
    cache.of(A, read);
    await settle();
    const after = looks;
    now += FAVICON_EARLY_RETRY_MS + 1;
    cache.of(A, read);
    expect(looks).toBe(after);
    now += FAVICON_RETRY_MS;
    cache.of(A, read);
    await settle();
    expect(looks).toBe(after + 1);
  });

  it('answers nothing at first, never waits, and carries the icon on the next status', async () => {
    const { FaviconCache } = await import('../../../daemon/worker/favicon.ts');
    let release: (value: { favicon: string }) => void = () => undefined;
    let looks = 0;
    const cache = new FaviconCache(() => 0);
    const read = () => {
      looks += 1;
      return new Promise<{ favicon: string }>(resolve => {
        release = resolve;
      });
    };
    expect(cache.of(A, read)).toEqual({});
    expect(cache.of(A, read)).toEqual({});
    expect(looks).toBe(1);
    release({ favicon: 'data:image/png;base64,AAAA' });
    await settle();
    expect(cache.of(A, read)).toEqual({ favicon: 'data:image/png;base64,AAAA' });
    expect(looks).toBe(1);
  });

  it('asks again on a new address or a new document, and never shows one page’s icon on another', async () => {
    const { FaviconCache } = await import('../../../daemon/worker/favicon.ts');
    let next: { favicon: string } = { favicon: 'data:image/png;base64,AAAA' };
    const cache = new FaviconCache(() => 0);
    const read = async () => next;
    cache.of(A, read);
    await settle();
    expect(cache.of(A, read).favicon).toBe('data:image/png;base64,AAAA');
    next = { favicon: 'data:image/png;base64,BBBB' };
    expect(cache.of('L1\nhttps://b.test/', read)).toEqual({});
    await settle();
    expect(cache.of('L1\nhttps://b.test/', read).favicon).toBe('data:image/png;base64,BBBB');
    // The same address in a NEW document (a reload, a different page at the same address) is a different key.
    next = { favicon: 'data:image/png;base64,CCCC' };
    expect(cache.of('L2\nhttps://b.test/', read)).toEqual({});
    await settle();
    expect(cache.of('L2\nhttps://b.test/', read).favicon).toBe('data:image/png;base64,CCCC');
    expect(cache.of('L1\nhttps://b.test/', read)).toEqual({});
  });

  it('leaves a missing icon alone for a minute, then looks once more; a throwing look is "unavailable"', async () => {
    const { FaviconCache } = await import('../../../daemon/worker/favicon.ts');
    let now = 0;
    let looks = 0;
    const cache = new FaviconCache(() => now);
    const read = async (): Promise<never> => {
      looks += 1;
      throw new Error('page gone');
    };
    cache.of(A, read);
    await settle();
    expect(cache.of(A, read)).toEqual({ faviconWhy: 'unavailable' });
    now = FAVICON_RETRY_MS - 1;
    cache.of(A, read);
    expect(looks).toBe(1);
    now = FAVICON_RETRY_MS + 1;
    cache.of(A, read);
    expect(looks).toBe(2);
  });
});

describe('reading through DevTools', () => {
  const wait = async <T>(_ms: number, work: Promise<T>): Promise<T> => await work;
  const port = (answers: Record<string, unknown>) => ({
    send: async (method: string, _params: Readonly<Record<string, unknown>>) => {
      const answer = answers[method];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  const tree = (loaderId: string) => ({ frameTree: { frame: { id: 'F', loaderId } } });
  const world = {
    'Page.getFrameTree': tree('L1'),
    'Page.createIsolatedWorld': { executionContextId: 1 },
  };
  const nothing = { read: async (): Promise<undefined> => undefined };
  const links = (value: unknown) => ({ ...world, 'Runtime.evaluate': { result: { value } } });

  it('asks the main frame for an isolated world, runs the one fixed locate expression there, and asks the network for nothing', async () => {
    const { readFaviconVia } = await import('../../../daemon/worker/adapters/favicon-read.ts');
    const calls: string[] = [];
    const sent: unknown[] = [];
    const asked: string[][] = [];
    const reading = await readFaviconVia(
      {
        send: async (method, params) => {
          calls.push(method);
          sent.push(params);
          if (method === 'Page.getFrameTree') return tree('L1');
          if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
          return { result: { value: { links: ['https://site.test/a.png'] } } };
        },
      },
      wait,
      {
        read: async (href, loaderId) => {
          asked.push([href, loaderId]);
          return { bytes: png(16, 16), tooLarge: false };
        },
      },
      'L1',
    );
    expect(calls).toEqual(['Page.getFrameTree', 'Page.createIsolatedWorld', 'Runtime.evaluate', 'Page.getFrameTree']);
    expect(sent[1]).toMatchObject({ frameId: 'F', worldName: 'ferretry-favicon' });
    expect(sent[2]).toMatchObject({ contextId: 7, expression: FAVICON_LOCATE, returnByValue: true });
    expect(sent[2]).not.toHaveProperty('awaitPromise');
    expect(asked).toEqual([['https://site.test/a.png', 'L1']]);
    expect(reading.favicon).toStartWith('data:image/png;base64,');
  });

  it('says "unavailable" when there is no frame, no world or no usable answer', async () => {
    const { readFaviconVia } = await import('../../../daemon/worker/adapters/favicon-read.ts');
    expect(await readFaviconVia(port({ 'Page.getFrameTree': {} }), wait, nothing, 'L1')).toEqual({
      faviconWhy: 'unavailable',
    });
    expect(
      await readFaviconVia(
        port({ 'Page.getFrameTree': tree('L1'), 'Page.createIsolatedWorld': {} }),
        wait,
        nothing,
        'L1',
      ),
    ).toEqual({ faviconWhy: 'unavailable' });
    expect(await readFaviconVia(port(links(undefined)), wait, nothing, 'L1')).toEqual({ faviconWhy: 'unavailable' });
    expect(await readFaviconVia(port(links({ why: 'none' })), wait, nothing, 'L1')).toEqual({
      faviconWhy: 'unavailable',
    });
    expect(
      await readFaviconVia(port({ ...world, 'Runtime.evaluate': { exceptionDetails: {} } }), wait, nothing, 'L1'),
    ).toEqual({ faviconWhy: 'unavailable' });
  });

  it('says "none" for a page that names no icon link', async () => {
    const { readFaviconVia } = await import('../../../daemon/worker/adapters/favicon-read.ts');
    expect(await readFaviconVia(port(links({ links: [] })), wait, nothing, 'L1')).toEqual({ faviconWhy: 'none' });
  });

  it('asks Chrome for the document’s policies right before drawing an SVG, and draws only on a clear yes', async () => {
    const { readFaviconVia } = await import('../../../daemon/worker/adapters/favicon-read.ts');
    const svg = {
      bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      tooLarge: false,
      mime: 'image/svg+xml',
    };
    const seen = { read: async (): Promise<typeof svg> => svg };
    const run = async (status: unknown, version = '156.0.8078.47') => {
      const calls: string[] = [];
      const reading = await readFaviconVia(
        {
          send: async (method, params) => {
            calls.push(method);
            if (method === 'Page.getFrameTree') return tree('L1');
            if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
            if (method === 'Network.getSecurityIsolationStatus') {
              expect(params).toEqual({ frameId: 'F' });
              if (status instanceof Error) throw status;
              return status;
            }
            if (method === 'Runtime.callFunctionOn') return { result: { value: { why: 'unsupported' } } };
            return { result: { value: { links: ['https://site.test/a.svg'] } } };
          },
        },
        wait,
        seen,
        'L1',
        version,
      );
      return { calls, reading };
    };
    const allowed = await run({ status: { csp: [{ effectiveDirectives: "img-src 'self' data:" }] } });
    expect(allowed.calls.slice(-3, -1)).toEqual(['Network.getSecurityIsolationStatus', 'Runtime.callFunctionOn']);
    for (const refused of [{ status: { csp: [{ effectiveDirectives: "img-src 'self'" }] } }, {}]) {
      const none = await run(refused);
      expect(none.calls).not.toContain('Runtime.callFunctionOn');
      expect(none.reading).toEqual({ faviconWhy: 'unsupported' });
    }
    // A failed call is no draw either: the look fails (the cache turns that into "unavailable") and nothing was asked of the page.
    const failed: string[] = [];
    await expect(
      readFaviconVia(
        {
          send: async method => {
            failed.push(method);
            if (method === 'Page.getFrameTree') return tree('L1');
            if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
            if (method === 'Network.getSecurityIsolationStatus') throw new Error('the page did not answer in time');
            return { result: { value: { links: ['https://site.test/a.svg'] } } };
          },
        },
        wait,
        seen,
        'L1',
        '156.0.8078.47',
      ),
    ).rejects.toThrow('did not answer');
    expect(failed).not.toContain('Runtime.callFunctionOn');
    // No csp from a Chrome too old to say: no draw; from one that says, a draw.
    expect((await run({ status: {} }, '120.0.1.1')).calls).not.toContain('Runtime.callFunctionOn');
    expect((await run({ status: {} })).calls).toContain('Runtime.callFunctionOn');
  });

  it('reads nothing of a document that is not the one asked for, and discards a read that a navigation interrupted', async () => {
    const { readFaviconVia } = await import('../../../daemon/worker/adapters/favicon-read.ts');
    const reads: string[] = [];
    const seen = {
      read: async (href: string): Promise<{ bytes: Uint8Array; tooLarge: false }> => {
        reads.push(href);
        return { bytes: png(16, 16), tooLarge: false };
      },
    };
    // Another document is already in the main frame: the page is not even read.
    expect(
      await readFaviconVia(
        port({ ...links({ links: ['https://site.test/a.png'] }), 'Page.getFrameTree': tree('L2') }),
        wait,
        seen,
        'L1',
      ),
    ).toEqual({
      faviconWhy: 'unavailable',
    });
    expect(reads).toEqual([]);
    // The document is replaced while the answer was being picked: the picture is not given.
    let trees = 0;
    const racing = {
      send: async (method: string) => {
        if (method === 'Page.getFrameTree') {
          trees += 1;
          return tree(trees === 1 ? 'L1' : 'L2');
        }
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
        return { result: { value: { links: ['https://site.test/a.png'] } } };
      },
    };
    expect(await readFaviconVia(racing, wait, seen, 'L1')).toEqual({ faviconWhy: 'unavailable' });
    expect(reads).toEqual(['https://site.test/a.png']);
  });
});
