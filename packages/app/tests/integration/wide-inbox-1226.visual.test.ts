/** THROWAWAY (burrell, 2026-12-26): the Inbox over a page at 1280 and 1440, Paint, measured and pictured. Not part of any branch. */
import { beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const host = visualScene({ entry: scene, shots: 'WIDEINBOX' });
beforeAll(async () => {
  await sharedChromium();
}, 400_000);

const OUT = process.env.FY_WIDEINBOX_SHOTS_DIR ?? '/tmp';

const measure = () => {
  const r = (el: Element | null) => {
    if (el === null) return null;
    const b = el.getBoundingClientRect();
    return { top: Math.round(b.top * 10) / 10, bottom: Math.round(b.bottom * 10) / 10, left: Math.round(b.left), right: Math.round(b.right), h: Math.round(b.height * 10) / 10, w: Math.round(b.width) };
  };
  const visible = (el: Element | null) => {
    if (el === null) return false;
    const b = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return b.width > 1 && b.height > 1 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const panel = document.querySelector('.fy-overlay__panel');
  const body = document.querySelector('.fy-overlay__body');
  const head = document.querySelector('.fy-inbox-head');
  const heading = document.querySelector('.fy-places__heading');
  const first = (sel: string) => document.querySelector(sel);
  const inboxRows = [...document.querySelectorAll('.fy-inbox-row')];
  const reqRows = [...document.querySelectorAll('.fy-request-row')];
  const p = r(panel);
  const gaps = inboxRows.slice(1).map((row, i) => Math.round((row.getBoundingClientRect().top - (inboxRows[i] as Element).getBoundingClientRect().bottom) * 10) / 10);
  const firstItem = inboxRows[0] ?? null;
  const firstReq = reqRows[0] ?? null;
  const title = (row: Element) => row.querySelector('.fy-ask-row__title');
  const lines = (row: Element) => {
    const t = title(row);
    if (t === null) return 0;
    const lh = parseFloat(getComputedStyle(t).lineHeight) || 20;
    return Math.round(t.getBoundingClientRect().height / lh);
  };
  return {
    overlayHeadTitle: visible(document.querySelector('.fy-overlay__head')) ? document.querySelector('.fy-overlay__head')?.textContent : null,
    closeButtons: document.querySelectorAll('[data-overlay-close]').length,
    panel: p,
    body: r(body),
    head: r(head),
    headTop_from_panel: p && head ? Math.round((head.getBoundingClientRect().top - p.top) * 10) / 10 : null,
    agendaHeading: { exists: heading !== null, visible: visible(heading), text: heading?.textContent ?? null, rect: r(heading) },
    h1: [...document.querySelectorAll('h1')].map(h => ({ text: h.textContent, visible: visible(h) })),
    requestGroup: r(first('.fy-requests-group')),
    firstRequestFromPanelTop: p && firstReq ? Math.round((firstReq.getBoundingClientRect().top - p.top) * 10) / 10 : null,
    firstItemFromPanelTop: p && firstItem ? Math.round((firstItem.getBoundingClientRect().top - p.top) * 10) / 10 : null,
    firstItemFromBodyTop: body && firstItem ? Math.round((firstItem.getBoundingClientRect().top - body.getBoundingClientRect().top) * 10) / 10 : null,
    requestRowHeights: reqRows.map(x => ({ h: Math.round(x.getBoundingClientRect().height * 10) / 10, lines: lines(x) })),
    rowHeights: inboxRows.map(x => ({ title: (title(x)?.textContent ?? '').slice(0, 30), h: Math.round(x.getBoundingClientRect().height * 10) / 10, lines: lines(x), got: (() => { const b = [...x.querySelectorAll('button')].find(bb => (bb.textContent ?? '').trim() === 'Got it'); if (!b) return null; const bb = b.getBoundingClientRect(); const rr = x.getBoundingClientRect(); return { top_in_row: Math.round((bb.top - rr.top) * 10) / 10, h: Math.round(bb.height), rightGap: Math.round(rr.right - bb.right) }; })() })),
    gapsBetweenRows: gaps,
    scrollerPad: body ? getComputedStyle(body).padding : null,
    sorting: [...document.querySelectorAll('.fy-inbox-head button')].map(b => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim()),
  };
};

const CELLS: Array<readonly [number, 'light' | 'dark']> = [
  [1280, 'light'], [1280, 'dark'], [1440, 'light'], [1440, 'dark'],
];
describe('wide inbox', () => {
  for (const [width, mode] of CELLS)
    for (const req of ['plain', 'req'] as const)
      it.concurrent(`${width} paint ${mode} ${req}`, async () => {
        await host.open({ width, scheme: mode }, async (page, run) => {
          await run.goto(`/d/ws/ferrets?theme=watercolour-${mode}&style=paint&inbox=${req}`);
          await page.waitForSelector('[data-sbar-session]', { timeout: 60_000 });
          await page.evaluate(() => {
            window.history.pushState({}, '', '/d/ws/agenda');
            window.dispatchEvent(new PopStateEvent('popstate'));
          });
          await page.waitForSelector('.fy-overlay__panel [data-asks-page]', { timeout: 60_000 });
          await settled(page);
          if (req === 'req') await page.waitForSelector('.fy-request-row', { timeout: 30_000 });
          await page.waitForTimeout(600);
          const name = `${width}-paint-${mode}-${req}`;
          const results: Record<string, unknown> = {};
          results['needs'] = await page.evaluate(measure);
          await run.shot(page, `${name}-needs`);
          await page.click('[data-inbox-filter="updates"]');
          await page.waitForSelector(".fy-inbox-row", { timeout: 30_000 });
          await page.waitForTimeout(600);
          await settled(page);
          results['updates'] = await page.evaluate(measure);
          await run.shot(page, `${name}-updates`);
          appendFileSync(`${OUT}/measure.jsonl`, `${JSON.stringify({ name, results })}\n`);
        });
      });
});
