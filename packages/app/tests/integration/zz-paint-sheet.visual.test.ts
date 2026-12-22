/**
 * SCRATCH, not for merge: the picture sheet for the Paint parts (TRAIN 24, step 1). The real app over the fake machine of
 * `fixtures/zz-paint-scene.tsx` (invented ferrets, nothing real), in the Paint look, once as it is today and once per trial
 * stylesheet `fixtures/zz-paint-trial-<name>.css`. Output: FY_PAINTSHEET_SHOTS_DIR/<variant>-<width>-<scheme>-<screen>.png
 */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(240_000);
const here = new URL('./fixtures/', import.meta.url).pathname;
const scene = visualScene({ entry: join(here, 'zz-paint-scene.tsx'), server: true, shots: 'PAINTSHEET' });
const outDir = process.env.FY_PAINTSHEET_SHOTS_DIR ?? '';

const trials = (await readdir(here)).filter(f => /^zz-paint-trial-.*\.css$/u.test(f)).map(f => f.slice(14, -4));
const wanted = (process.env.FY_PAINTSHEET_VARIANTS ?? ['today', ...trials].join(',')).split(',');
const SCREENS = [
  { name: 'list', widths: [390], path: '/d/ws/ferrets', ready: '[data-sbar-session]' },
  { name: 'chat', widths: [390, 1280], path: '/d/ws/ferrets/mika/chat', ready: '[data-composer-send]' },
  { name: 'settings', widths: [390, 1280], path: '/d/ws/settings/device', ready: '.fy-page' },
  { name: 'dialog', widths: [390, 1280], path: '/d/ws/settings/device', ready: '[role="dialog"]', extra: '&dialog=1' },
] as const;

const css = async (variant: string): Promise<string> =>
  variant === 'today' ? '' : await readFile(join(here, `zz-paint-trial-${variant}.css`), 'utf8');

/** Opens one screen in one look; the trial sheet is added after the page drew, then the page settles again. */
const draw = async (
  page: Page,
  run: { goto: (p: string) => Promise<void> },
  variant: string,
  scheme: string,
  s: (typeof SCREENS)[number],
) => {
  const extra = 'extra' in s ? s.extra : '';
  await run.goto(`${s.path}?style=paint&palette=watercolour&mode=${scheme}${extra}`);
  await page.waitForSelector(s.ready, { timeout: 60_000 });
  await settled(page);
  const sheet = await css(variant);
  if (sheet !== '') await page.addStyleTag({ content: sheet });
  await settled(page);
};

const OUTLINE = [
  '.kt-btn[data-variant="primary"]',
  '.kt-btn:not([data-variant])',
  '.kt-composer',
  '[data-composer-send]',
  '[data-sbar-session]',
  '[data-sbar-session][aria-current], [data-sbar-session][data-active="true"], [data-sbar-session][aria-selected="true"]',
  '.kt-groupcard',
  '.kt-panel',
  '.kt-tab',
  '.kt-tab[aria-selected="true"]',
  '.kt-tabbar',
  '[role="switch"]',
  '[role="dialog"]',
  '.kt-bubble',
  '.kt-code-block',
  '.kt-tool',
  '.kt-input',
  '.kt-badge',
  '.kt-navpill',
  '.kt-row',
  '.kt-label',
  '[data-avatar], .fy-avatar, [class*="avatar"]',
] as const;

describe('paint sheet', () => {
  for (const variant of wanted)
    for (const scheme of ['light', 'dark'] as const)
      it(`${variant} ${scheme}`, async () => {
        for (const s of SCREENS)
          for (const width of s.widths)
            await scene.open({ width, scheme }, async (page, run) => {
              await draw(page, run, variant, scheme, s);
              await run.shot(page, `${variant}-${width}-${scheme}-${s.name}`);
              if (width === 1280 && s.name === 'chat') {
                // the close-ups at 2x: composer, a row, a button, an avatar
                const dpr2 = await page
                  .context()
                  .browser()!
                  .newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: scheme });
                await dpr2.route('**/*', async r =>
                  new URL(r.request().url()).origin === run.origin ? await r.continue() : await r.abort(),
                );
                const p2 = await dpr2.newPage();
                await draw(p2, { goto: async p => void (await p2.goto(`${run.origin}${p}`)) }, variant, scheme, s);
                const grab = async (name: string, sel: string, pad = 14) => {
                  const box = await p2.locator(sel).first().boundingBox();
                  if (box === null || outDir === '') return;
                  await p2.screenshot({
                    path: join(outDir, `${variant}-close-${scheme}-${name}.png`),
                    clip: {
                      x: Math.max(0, box.x - pad),
                      y: Math.max(0, box.y - pad),
                      width: Math.min(1280, box.width + pad * 2),
                      height: box.height + pad * 2,
                    },
                  });
                };
                await grab('composer', '.kt-composer');
                await grab('row', '[data-sbar-session]');
                await grab('button', '.kt-btn[data-variant="primary"]');
                await dpr2.close();
              }
              if (variant === 'today' && scheme === 'light' && width === 1280 && s.name === 'chat' && outDir !== '') {
                const rows = await page.evaluate(
                  (sels: readonly string[]) =>
                    sels.map(sel => {
                      const els = [...document.querySelectorAll<HTMLElement>(sel)];
                      const e = els[0];
                      if (e === undefined) return `${sel} -> none`;
                      const c = getComputedStyle(e);
                      return `${sel} -> n=${els.length} <${e.tagName.toLowerCase()} class="${e.className}" ${[
                        ...e.attributes,
                      ]
                        .filter(a => a.name.startsWith('data-') || a.name === 'role')
                        .map(a => `${a.name}="${a.value}"`)
                        .join(
                          ' ',
                        )}> bg=${c.backgroundColor} img=${c.backgroundImage.slice(0, 60)} border=${c.borderTopWidth} ${c.borderTopColor} radius=${c.borderRadius} shadow=${c.boxShadow.slice(0, 80)}`;
                    }),
                  OUTLINE,
                );
                await mkdir(outDir, { recursive: true });
                await writeFile(join(outDir, 'outline.txt'), `${rows.join('\n')}\n`);
              }
            });
      });
});
