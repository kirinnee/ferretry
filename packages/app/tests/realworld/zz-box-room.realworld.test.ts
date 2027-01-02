import { it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const scene = visualScene({ entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'BOXROOM' });
const SIZE_KEY = 'fy:conversation:composer-size';
const WORDS = 'Message this ferret with a sentence that is long enough to fill the line from one side to the other and then to go on for a second and even a third one';
const VIS = '.fy-composer:visible';

const read = (page: Page) =>
  page.evaluate(() => {
    const form = [...document.querySelectorAll<HTMLElement>('.fy-composer')].find(f => f.getBoundingClientRect().width > 0 && getComputedStyle(f).visibility === 'visible' && f.closest('[data-chat-foot="away"]') === null);
    if (form === undefined) return 'no box';
    const row = form.querySelector<HTMLElement>('.fy-composer-row')!;
    const r = row.getBoundingClientRect();
    const border = Number.parseFloat(getComputedStyle(row).borderLeftWidth);
    const field = row.querySelector<HTMLElement>('.fy-composer-input-layer :is(textarea, .fy-live-editor)')!;
    const f = field.getBoundingClientRect();
    const n = (v: number) => Math.round(v * 10) / 10;
    let first = Number.NaN, last = Number.NaN;
    const walk = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t !== null; t = walk.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const box of range.getClientRects()) {
        if (box.width === 0) continue;
        first = Number.isNaN(first) ? box.left : Math.min(first, box.left);
        last = Number.isNaN(last) ? box.right : Math.max(last, box.right);
      }
    }
    const plus = row.querySelector<HTMLElement>('[data-composer-attach]');
    const svg = plus?.querySelector('svg')?.getBoundingClientRect();
    const p = plus?.getBoundingClientRect();
    const send = row.querySelector('[data-composer-send]')?.getBoundingClientRect();
    const keys = [...row.querySelectorAll<HTMLElement>('button')].map(b => b.getBoundingClientRect()).filter(b => b.width > 0).sort((a, b) => a.top - b.top || a.left - b.left);
    let over = 0;
    for (const a of keys) for (const b of keys) if (a !== b && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) over += 1;
    const actions = form.querySelector<HTMLElement>('.fy-composer-actions');
    const model = actions?.querySelector<HTMLElement>('[data-runtime-chip="model"] > span');
    let modelLeft = Number.NaN;
    if (model) { const range = document.createRange(); range.selectNodeContents(model); modelLeft = range.getBoundingClientRect().left; }
    const ends = actions === null ? [] : [...actions.querySelectorAll<HTMLElement>('button, svg')].map(b => b.getBoundingClientRect().right);
    const sign = form.querySelector('.fy-composer-sign > svg')?.getBoundingClientRect();
    return JSON.stringify({
      size: form.dataset.composerSize, phone: form.dataset.composerLayout === 'phone', tall: form.hasAttribute('data-composer-tall'), border,
      fieldL: n(f.left - r.left), fieldR: n(r.right - f.right), letterL: n(first - r.left), letterR: n(r.right - last),
      plusInk: svg ? n(svg.left + 3 - r.left) : null, plusTarget: p ? [n(p.left - r.left), n(p.width), n(p.height)] : null,
      sendR: send ? n(r.right - send.right) : null, sign: sign ? n(sign.left - r.left) : null, over,
      model: n(modelLeft - r.left), cut: model ? n(model.scrollWidth - model.clientWidth) : null, modelW: model ? n(model.clientWidth) : null,
      actionsOver: actions ? n(Math.max(...ends) - actions.getBoundingClientRect().right) : null,
      ringMarks: actions ? [...actions.querySelectorAll('.fy-ring__mark')].filter(m => m.getBoundingClientRect().width > 0).length : null,
      rowH: n(r.height), formH: n(form.getBoundingClientRect().height), rowW: n(r.width), page: document.documentElement.scrollWidth - innerWidth,
    });
  });
const at = (path: string, style: string, mode: string, more = '') =>
  `${path}?theme=studio-${mode}&style=${style}&palette=${style === 'paint' ? 'watercolour' : 'studio'}&mode=${mode}${more}`;
const shot = async (page: Page, name: string) => {
  const dir = process.env.FY_BOXROOM_SHOTS_DIR ?? '';
  if (dir === '') return;
  const box = await page.locator(VIS).last().boundingBox();
  const view = page.viewportSize()!;
  if (box === null) return;
  const y = Math.max(0, box.y - 10);
  await page.screenshot({ path: `${dir}/${name}.jpg`, type: 'jpeg', quality: 72, clip: { x: Math.max(0, box.x - 12), y, width: Math.min(view.width, box.width + 24), height: Math.min(view.height - y, box.height + 20) } });
};
const PICTURED = new Set(['paint-light', 'paint-dark', 'neo-light', 'neumorphism-light']);

const box = async (page: Page, run: { goto: (p: string) => Promise<void> }, name: string, path: string, size: 'large' | 'compact' | undefined, pic: boolean) => {
  await run.goto(path);
  await page.evaluate(([k, v]) => (v === '' ? localStorage.removeItem(k as string) : localStorage.setItem(k as string, v as string)), [SIZE_KEY, size ?? '']);
  await run.goto(path);
  await page.waitForSelector(VIS, { timeout: 60_000 });
  await settled(page, { within: 30_000 }).catch(() => undefined);
  const field = page.locator(`${VIS} .fy-composer-input-layer :is(textarea, .fy-live-editor)`).last();
  process.stdout.write(`BOX ${name} empty ${await read(page)}\n`);
  await field.click();
  if (pic) await shot(page, `${name}-empty`);
  await page.keyboard.type(WORDS, { delay: 0 });
  await page.waitForTimeout(150);
  process.stdout.write(`BOX ${name} words ${await read(page)}\n`);
  if (pic) await shot(page, `${name}-words`);
};

const only = process.env.BOX_PART ?? '';
if (only === '' || only === 'widths')
  for (const width of [344, 360, 375, 390, 757, 1280])
    it(`widths ${width}`, () =>
      scene.open({ width, height: width < 800 ? 844 : 900, scheme: 'light' }, async (page, run) => {
        for (const style of ['paint', 'neo', 'neumorphism']) {
          await box(page, run, `${style}-light-${width}-large`, at('/d/ws/ferrets/zoe/chat', style, 'light'), 'large', true);
          if (width === 344 || width === 390 || width === 1280)
            await box(page, run, `${style}-light-${width}-compact`, at('/d/ws/ferrets/zoe/chat', style, 'light'), 'compact', width !== 344);
        }
        if (width === 390 || width === 1280) {
          await box(page, run, `paint-light-${width}-new`, at('/d/ws/new', 'paint', 'light'), undefined, true);
          await box(page, run, `paint-light-${width}-busy`, at('/d/ws/ferrets/zoe/chat', 'paint', 'light', '&busy=zoe'), 'large', false);
          await run.goto(at('/d/ws/ferrets/zoe/chat', 'paint', 'light', '&asks=1&cards=tonight'));
          await page.waitForSelector('[data-chat-answers-open]', { timeout: 60_000 });
          await page.locator('[data-chat-answers-open]').click();
          await page.waitForSelector('[data-item-sign] svg');
          await settled(page, { within: 30_000 }).catch(() => undefined);
          process.stdout.write(`BOX item-${width} empty ${await read(page)}\n`);
          await shot(page, `item-${width}-empty`);
        }
      }));
if (only === '' || only === 'styles')
  it('every style at 390, light and dark', () =>
    scene.open({ width: 390, height: 844, scheme: 'light' }, async (page, run) => {
      for (const style of ['accessible','antiposh','briefing','exaggerated','geist','genz','glass','hud','lucid','mission','neo','neumorphism','paint','pixel','raw','retro','studio','swiss'])
        for (const mode of ['light', 'dark']) {
          await run.goto(at('/d/ws/ferrets/zoe/chat', style, mode));
          await page.waitForSelector(VIS, { timeout: 60_000 });
          await page.waitForTimeout(200);
          const now = await page.evaluate(() => `${document.documentElement.dataset.style}/${document.documentElement.dataset.mode}`);
          process.stdout.write(`BOX ${style}-${mode}-390 is=${now} ${await read(page)}\n`);
        }
    }));
void PICTURED;
