#!/usr/bin/env bun
/**
 * Writes the brand files: every svg and png of the logo (the favicon, the app icons, the badge, `docs/brand`) and the landing
 * page's ferret pictures (`packages/app/public/landing`), from the
 * drawings the app itself draws (`packages/app/scripts/brand-files.tsx` -> `packages/app/src/ui/ferret/marks.tsx`).
 *
 *   bun scripts/local/gen-brand.ts            write the svg files, then render the png files
 *   bun scripts/local/gen-brand.ts --svg      the svg files only (no browser)
 *
 * The svgs are plain text and `packages/app/tests/unit/brand-files.test.tsx` checks the committed ones equal what this writes.
 * The pngs are rendered by Google Chrome through playwright-core (one page per file, a transparent background), so they are
 * not byte-stable across Chrome versions: they are committed, not tested. Run it after any change to the head drawings.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright-core';
import {
  appIconSvg,
  badgeSvg,
  headMarkSvg,
  maskableSvg,
  SVG_FILES,
  wordmarkSvg,
} from '../../packages/app/scripts/brand-files.tsx';

const root = join(import.meta.dir, '..', '..');

interface Picture {
  /** Where it goes, from the repo root. */
  readonly out: string;
  readonly svg: string;
  /** Width and height in px. */
  readonly width: number;
  readonly height: number;
  /** A page colour behind it (none: transparent). */
  readonly behind?: string;
  /** Show it this many times bigger with no smoothing (a 16 px drawing, blown up so a reader can see its pixels). */
  readonly magnify?: number;
}

const ICONS = 'packages/app/public/icons';
const BRAND = 'docs/brand/png';

const square = (out: string, svg: string, px: number, rest: Partial<Picture> = {}): Picture => ({
  out,
  svg,
  width: px,
  height: px,
  ...rest,
});

const PICTURES: readonly Picture[] = [
  square(`${ICONS}/favicon-16.png`, headMarkSvg(16), 16),
  square(`${ICONS}/favicon-32.png`, headMarkSvg(32), 32),
  square(`${ICONS}/apple-touch-icon.png`, maskableSvg(), 180),
  square(`${ICONS}/icon-any-192.png`, appIconSvg(), 192),
  square(`${ICONS}/icon-any-512.png`, appIconSvg(), 512),
  square(`${ICONS}/icon-192.png`, maskableSvg(), 192),
  square(`${ICONS}/icon-512.png`, maskableSvg(), 512),
  square(`${ICONS}/badge-96.png`, badgeSvg(), 96),
  square(`${BRAND}/mark-512.png`, headMarkSvg(64), 512),
  square(`${BRAND}/mark-16-at-12x.png`, headMarkSvg(16), 16, { magnify: 12 }),
  square(`${BRAND}/app-icon-512.png`, appIconSvg(), 512),
  square(`${BRAND}/maskable-512.png`, maskableSvg(), 512),
  square(`${BRAND}/badge-on-dark-96.png`, badgeSvg(), 96, { behind: '#2a2b33' }),
  { out: `${BRAND}/wordmark-960.png`, svg: wordmarkSvg('light'), width: 960, height: 162 },
  { out: `${BRAND}/wordmark-dark-960.png`, svg: wordmarkSvg('dark'), width: 960, height: 162 },
];

const write = (path: string, data: string | Uint8Array): void => {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
};

for (const [path, make] of Object.entries(SVG_FILES)) write(path, `${make()}\n`);
console.log(`wrote ${Object.keys(SVG_FILES).length} svg files`);

if (!process.argv.includes('--svg')) {
  const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (executablePath === null)
    throw new Error('gen-brand: no google-chrome or chromium on PATH (use --svg for the text files)');
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    for (const picture of PICTURES) {
      const page = await browser.newPage({
        deviceScaleFactor: 1,
        viewport: { width: picture.width * (picture.magnify ?? 1), height: picture.height * (picture.magnify ?? 1) },
      });
      const scale = picture.magnify ?? 1;
      const source = `data:image/svg+xml;base64,${Buffer.from(picture.svg).toString('base64')}`;
      const image = `<img src="${source}" style="display:block;width:${picture.width}px;height:${picture.height}px;${
        scale === 1 ? '' : `zoom:${scale};image-rendering:pixelated;`
      }">`;
      await page.setContent(`<body style="margin:0;background:${picture.behind ?? 'transparent'}">${image}</body>`);
      await page.evaluate(() => Promise.all(Array.from(document.images, i => i.decode())));
      write(picture.out, await page.screenshot({ omitBackground: picture.behind === undefined }));
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`wrote ${PICTURES.length} png files`);
}
