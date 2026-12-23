/**
 * SCRATCH, not for merge: the picture sheet for the Paint parts (TRAIN 24, step 1). The real app over the fake machine of
 * `fixtures/zz-paint-scene.tsx` (invented ferrets, nothing real), in the Paint look, once as it is today and once per trial
 * stylesheet `fixtures/zz-paint-trial-<name>.css`. Output: FY_PAINTSHEET_SHOTS_DIR/<variant>-<width>-<scheme>-<screen>.png
 */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type { Page } from 'playwright-core';
import { runStyleBuild } from '../../../plugins/conversation/app/vite-durian.ts';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(240_000);
const here = new URL('./fixtures/', import.meta.url).pathname;
const scene = visualScene({ entry: join(here, 'zz-paint-scene.tsx'), server: true, shots: 'PAINTSHEET' });
const durianStyles = runStyleBuild(
  dirname(
    createRequire(new URL('../../../plugins/conversation/package.json', import.meta.url).pathname).resolve(
      'durian-hypermedia/package.json',
    ),
  ),
);
const outDir = process.env.FY_PAINTSHEET_SHOTS_DIR ?? '';

const trials = (await readdir(here)).filter(f => /^zz-paint-trial-.*\.css$/u.test(f)).map(f => f.slice(14, -4));
const wanted = (process.env.FY_PAINTSHEET_VARIANTS ?? ['today', ...trials].join(',')).split(',');
const SCREENS = [
  { name: 'list', widths: [390, 1280], path: '/d/ws/ferrets', ready: '[data-sbar-session]' },
  { name: 'empty', widths: [390], path: '/d/ws/ferrets', ready: '[data-sbar-session]' },
  { name: 'picture', widths: [390], path: '/d/ws/ferrets/piper/chat', ready: '.fy-main' },
  { name: 'idea', widths: [390], path: '/d/ws/ferrets', ready: '[data-sbar-session]' },
  { name: 'chat', widths: [390, 1280], path: '/d/ws/ferrets/mika/chat', ready: '[data-composer-send]' },
  { name: 'projects', widths: [390, 1280], path: '/d/ws/projects', ready: '.fy-main' },
  { name: 'start', widths: [390, 1280], path: '/d/ws/new', ready: '.fy-main' },
  { name: 'inbox', widths: [390, 1280], path: '/d/ws/inbox', ready: '.fy-main' },
  { name: 'settings', widths: [390, 1280], path: '/d/ws/settings/device', ready: '.fy-page' },
  { name: 'dialog', widths: [390, 1280], path: '/d/ws/settings/device', ready: '[role="dialog"]', extra: '&dialog=1' },
] as const;

const dataUri = async (file: string): Promise<string> =>
  `url("data:image/png;base64,${(await readFile(join(here, file))).toString('base64')}")`;
const css = async (variant: string): Promise<string> => {
  if (variant === 'none') return '';
  const text = await readFile(join(here, `zz-paint-trial-${variant}.css`), 'utf8');
  if (variant === 'today') return text;
  let out = text
    .replaceAll('__OTOOTH_D__', await dataUri(`zz-paint-otooth-${variant}-D.png`))
    .replaceAll('__OGRANULE_D__', await dataUri(`zz-paint-ogranule-${variant}-D.png`))
    .replaceAll('__OTOOTH__', await dataUri(`zz-paint-otooth-${variant}.png`))
    .replaceAll('__OGRANULE__', await dataUri(`zz-paint-ogranule-${variant}.png`));
  for (const [tag, kind] of [
    ['TOOTH', 'tooth'],
    ['GRANULE', 'granule'],
  ] as const)
    for (const side of ['L', 'D'] as const)
      out = out.replaceAll(`__${tag}_${side}__`, await dataUri(`zz-paint-${kind}-${variant}-${side}.png`));
  return out;
};
const only = (name: string, fallback: readonly string[]): readonly string[] =>
  (process.env[`FY_PAINTSHEET_${name}`] ?? fallback.join(',')).split(',');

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
  await page.addStyleTag({ content: durianStyles });
  if (process.env.FY_PAINTSHEET_NOVEIL === '1')
    await page.addStyleTag({ content: '.fy-frame:not([data-chat-chrome]) .fy-main{background-image:none!important}' });
  await page.waitForSelector(s.ready, { timeout: 60_000 });
  await settled(page);
  // the phone list has no chosen row (the page is the list); mark mika's so the chosen look can be judged
  if (s.name === 'empty') {
    // the real empty state: the app's own painted ferret, shown where a list has nothing to list
    await page.locator('[data-sbar-filter="auto"]').click();
    await page.waitForSelector('[data-with-ferret]', { timeout: 20_000 });
    await settled(page);
  }
  if (s.name === 'idea') {
    // AN IDEA, not built: the list today shows a status dot per ferret. Here the app's own painted peeking ferrets (landing art) stand in a small size.
    const art = ['plum', 'silver', 'moss', 'plum', 'silver'];
    const files = await Promise.all(
      art.map(async a =>
        (await readFile(new URL(`../../public/landing/f-sit-${a}.svg`, import.meta.url).pathname)).toString('base64'),
      ),
    );
    await page.evaluate((svgs: string[]) => {
      document.querySelectorAll<HTMLElement>('[data-sbar-session]').forEach((row, i) => {
        const mark = row.querySelector<HTMLElement>('[role="img"]');
        if (mark === null) return;
        const img = document.createElement('img');
        img.src = `data:image/svg+xml;base64,${svgs[i % svgs.length]}`;
        img.style.cssText = 'width:40px;height:40px;object-fit:contain;flex:none;margin:-4px 0';
        mark.replaceWith(img);
      });
    }, files);
  }
  if (s.name === 'list' || s.name === 'idea')
    await page.evaluate(() =>
      document.querySelector('[data-sbar-session="mika"]')?.setAttribute('aria-current', 'page'),
    );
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
  'pre',
  '[class*="code"]',
  '[data-sbar-session] [role="img"] > span',
  '.fy-phone-title',
  '.fy-sbar',
] as const;

const outline = async (page: Page) => {
  const rows = await page.evaluate(
    (sels: readonly string[]) =>
      sels.map(sel => {
        const els = [...document.querySelectorAll<HTMLElement>(sel)];
        const e = els[0];
        if (e === undefined) return `${sel} -> none`;
        const c = getComputedStyle(e);
        return `${sel} -> n=${els.length} <${e.tagName.toLowerCase()} class="${e.className}" ${[...e.attributes]
          .filter(a => a.name.startsWith('data-') || a.name === 'role' || a.name.startsWith('aria-'))
          .map(a => `${a.name}="${a.value}"`)
          .join(
            ' ',
          )}> bg=${c.backgroundColor} img=${c.backgroundImage.slice(0, 60)} border=${c.borderTopWidth} ${c.borderTopColor} radius=${c.borderRadius} shadow=${c.boxShadow.slice(0, 80)}`;
      }),
    OUTLINE,
  );
  const composer = await page.evaluate(() => {
    let e = document.querySelector<HTMLElement>('[data-composer-send]');
    const out: string[] = [];
    for (let i = 0; e && i < 8; i++, e = e.parentElement)
      out.push(
        `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 80)} [${[...e.attributes]
          .filter(a => a.name.startsWith('data-'))
          .map(a => a.name)
          .join(',')}] ${Math.round(e.getBoundingClientRect().width)}`,
      );
    return out;
  });
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'outline.txt'), `${rows.join('\n')}\n--composer chain\n${composer.join('\n')}\n`);
};
describe('paint sheet', () => {
  for (const variant of wanted)
    for (const scheme of only('SCHEMES', ['light', 'dark']) as readonly ('light' | 'dark')[])
      it(`${variant} ${scheme}`, async () => {
        for (const s of SCREENS.filter(x =>
          only(
            'SCREENS',
            SCREENS.map(y => y.name),
          ).includes(x.name),
        ))
          for (const width of s.widths.filter(w => only('WIDTHS', ['390', '1280']).includes(String(w))))
            await scene.open(
              { width, scheme },
              async (page, run) => {
                await draw(page, run, variant, scheme, s);
                if (outDir !== '')
                  await page.screenshot({
                    path: join(
                      outDir,
                      `${variant}-${width}-${scheme}-${s.name}.${process.env.FY_PAINTSHEET_PNG === '1' ? 'png' : 'jpg'}`,
                    ),
                    type: process.env.FY_PAINTSHEET_PNG === '1' ? 'png' : 'jpeg',
                    ...(process.env.FY_PAINTSHEET_PNG === '1' ? {} : { quality: 90 }),
                  });
                if (variant === 'today' && scheme === 'light' && width === 1280 && s.name === 'chat')
                  await outline(page);
                if (
                  width === 1280 &&
                  s.name === 'chat' &&
                  process.env.FY_PAINTSHEET_ONLY !== 'outline' &&
                  process.env.FY_PAINTSHEET_NOCLOSE !== '1'
                ) {
                  // the close-ups at 2x: composer, a row, a button, an avatar
                  const dpr2 = await page
                    .context()
                    .browser()!
                    .newContext({
                      viewport: { width: 1280, height: 800 },
                      deviceScaleFactor: 2,
                      colorScheme: scheme,
                      reducedMotion: 'reduce',
                    });
                  await dpr2.route('**/*', async r =>
                    new URL(r.request().url()).origin === run.origin ? await r.continue() : await r.abort(),
                  );
                  const p2 = await dpr2.newPage();
                  await draw(p2, { goto: async p => void (await p2.goto(`${run.origin}${p}`)) }, variant, scheme, s);
                  const grab = async (name: string, sel: string, pad = 14, maxW = 1280) => {
                    const box = await p2
                      .locator(sel)
                      .first()
                      .boundingBox({ timeout: 5_000 })
                      .catch(() => null);
                    if (box === null || outDir === '') return;
                    await p2.screenshot({
                      path: join(outDir, `${variant}-close-${scheme}-${name}.png`),
                      clip: {
                        x: Math.max(0, box.x - pad),
                        y: Math.max(0, box.y - pad),
                        width: Math.min(maxW, box.width + pad * 2),
                        height: box.height + pad * 2,
                      },
                    });
                  };
                  await grab('composer', '.fy-composer-row', 14, 470);
                  await grab('send', '.fy-composer-send', 30);
                  await grab('row', '[data-sbar-session][aria-current]');
                  await grab('needs', '[data-sbar-needs-you]');
                  await grab('button', '.kt-btn[data-variant="primary"]');
                  await dpr2.close();
                }
              },
              { context: { reducedMotion: 'reduce' } },
            );
      });
});
