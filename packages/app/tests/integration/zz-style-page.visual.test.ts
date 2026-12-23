/**
 * SCRATCH, not for merge: the picture run for the owner's style page. The real app over abhinav's invented machine
 * (`fixtures/zz-paint-scene.tsx`, ?rows=10: ten ferrets, two Needs-you rows, working ones, a code box in the chat, the message box).
 * Env: FY_SP_OUT (folder), FY_SP_TAG (before|now), FY_SP_SECTIONS (1,2,3).
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { runStyleBuild } from '../../../plugins/conversation/app/vite-durian.ts';
import { PALETTES, STYLES } from '../../src/theme/catalog.ts';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const here = new URL('./fixtures/', import.meta.url).pathname;
const scene = visualScene({ entry: join(here, 'zz-paint-scene.tsx'), server: true, shots: 'STYLEPAGE' });
const durianStyles = runStyleBuild(
  dirname(
    createRequire(new URL('../../../plugins/conversation/package.json', import.meta.url).pathname).resolve(
      'durian-hypermedia/package.json',
    ),
  ),
);
const OUT = process.env.FY_SP_OUT ?? '/tmp/stylepage';
const TAG = process.env.FY_SP_TAG ?? 'now';
const SECTIONS = (process.env.FY_SP_SECTIONS ?? '1,2,3').split(',');
const SCHEMES = ['light', 'dark'] as const;
const hashes: string[] = [];
const sizes: string[] = [];

/** PNG bytes -> webp under `limit` bytes, by a canvas in a second page (no webp tool here). */
let converter: Page | null = null;
const toWebp = async (png: Buffer, limit: number): Promise<Buffer> => {
  if (converter === null) {
    const browser = await sharedChromium();
    converter = await (await browser.newContext()).newPage();
    await converter.setContent('<canvas id=c></canvas>');
  }
  const out = await converter.evaluate(
    async ([src, max]: [string, number]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${src}`;
      await image.decode();
      const canvas = document.getElementById('c') as HTMLCanvasElement;
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext('2d')?.drawImage(image, 0, 0);
      let last = '';
      for (const quality of [0.8, 0.72, 0.64, 0.56, 0.48, 0.4, 0.3]) {
        const blob = await new Promise<Blob>(done => canvas.toBlob(b => done(b as Blob), 'image/webp', quality));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let text = '';
        for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
        last = btoa(text);
        if (bytes.length <= max) break;
      }
      return last;
    },
    [png.toString('base64'), limit] as [string, number],
  );
  return Buffer.from(out, 'base64');
};

interface Shot {
  readonly file: string;
  readonly width: number;
  readonly height?: number;
  readonly dpr?: number;
  readonly scheme: 'light' | 'dark';
  readonly path: string;
  readonly query: string;
  readonly ready: string;
  readonly mark?: boolean;
  readonly limit: number;
}

const take = async (s: Shot): Promise<void> => {
  await scene.open(
    { width: s.width, scheme: s.scheme, ...(s.height === undefined ? {} : { height: s.height }) },
    async (page, run) => {
      await run.goto(`${s.path}?rows=10&${s.query}&mode=${s.scheme}`);
      await page.addStyleTag({ content: durianStyles });
      await page.waitForSelector(s.ready, { timeout: 60_000 });
      await settled(page);
      if (s.mark === true)
        await page.evaluate(() =>
          document.querySelector('[data-sbar-session="mika"]')?.setAttribute('aria-current', 'page'),
        );
      await settled(page);
      const png = await page.screenshot({ type: 'png' });
      hashes.push(`${createHash('sha256').update(png).digest('hex').slice(0, 16)} ${s.file}`);
      const webp = await toWebp(png, s.limit);
      sizes.push(`${s.file} ${webp.length}`);
      await writeFile(join(OUT, s.file), webp);
    },
    { context: { reducedMotion: 'reduce', ...(s.dpr === undefined ? {} : { deviceScaleFactor: s.dpr }) } },
  );
};

const PAINT = 'style=paint&palette=watercolour';
const shots = (scheme: 'light' | 'dark'): Shot[] => {
  const all: Shot[] = [];
  if (SECTIONS.includes('1'))
    all.push(
      { file: `s1-${TAG}-wide-${scheme}.webp`, width: 1280, scheme, path: '/d/ws/ferrets/mika/chat', query: PAINT, ready: '[data-composer-send]', limit: 290_000 },
      { file: `s1-${TAG}-phonelist-${scheme}.webp`, width: 390, dpr: 2, scheme, path: '/d/ws/ferrets', query: PAINT, ready: '[data-sbar-session]', mark: true, limit: 290_000 },
      { file: `s1-${TAG}-phonechat-${scheme}.webp`, width: 390, dpr: 2, scheme, path: '/d/ws/ferrets/mika/chat', query: PAINT, ready: '[data-composer-send]', limit: 290_000 },
      { file: `s1-${TAG}-dialog-${scheme}.webp`, width: 1280, scheme, path: '/d/ws/settings/device', query: `${PAINT}&dialog=1`, ready: '[role="dialog"]', limit: 290_000 },
      { file: `s1-${TAG}-phonedialog-${scheme}.webp`, width: 390, dpr: 2, scheme, path: '/d/ws/settings/device', query: `${PAINT}&dialog=1`, ready: '[role="dialog"]', limit: 290_000 },
    );
  const wide = (file: string, query: string): Shot => ({ file, width: 1100, height: 700, scheme, path: '/d/ws/ferrets/mika/chat', query, ready: '[data-composer-send]', limit: 140_000 });
  if (SECTIONS.includes('2') && TAG === 'now')
    for (const p of PALETTES) all.push(wide(`s2-${p.id}-${scheme}.webp`, `style=paint&palette=${p.id}`));
  if (SECTIONS.includes('3'))
    for (const st of STYLES) if (st.id !== 'paint') all.push(wide(`s3-${TAG}-${st.id}-${scheme}.webp`, `style=${st.id}&palette=${st.defaultPalette}`));
  return all;
};

describe('style page pictures', () => {
  for (const scheme of SCHEMES)
    it(`pictures ${TAG} ${scheme}`, async () => {
      await mkdir(OUT, { recursive: true });
      for (const s of shots(scheme)) await take(s);
      await writeFile(join(OUT, `hashes-${TAG}-${scheme}.txt`), `${hashes.join('\n')}\n`);
      await writeFile(join(OUT, `sizes-${TAG}-${scheme}.txt`), `${sizes.join('\n')}\n`);
      await writeFile(
        join(OUT, 'manifest.json'),
        JSON.stringify({
          styles: STYLES.map(x => ({ id: x.id, label: x.label, blurb: x.blurb, palette: x.defaultPalette, loud: 'loud' in x })),
          palettes: PALETTES.map(x => ({ id: x.id, label: x.label, blurb: x.blurb })),
        }),
      );
    });
});
