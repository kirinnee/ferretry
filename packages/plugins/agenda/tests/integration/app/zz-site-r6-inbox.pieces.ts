/** Round 4d, segment 6: the plugin approvals card, tall and filled. Each picture has 12 px of air above its first whole block and 12 px under its last one; no row is cut. */
import type { Piece } from './zz-site-r6-piece-kit.ts';

const note = (line: string): void => {
  (globalThis as { __siteNote?: (line: string) => void }).__siteNote?.(line);
};

export const ENTRY = 'fixtures/zz-site-r6-inbox-scene.tsx';

type Box = { x: number; y: number; width: number; height: number };
type Pg = Parameters<NonNullable<Piece['clip']>>[0];

/** What was drawn: every row with its height and words, and whether any old Requests box is on the page. */
const measure = (page: Pg) =>
  page.evaluate(() => {
    const n = (value: number): number => Math.round(value * 10) / 10;
    const words = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/gu, ' ').trim();
    return {
      head: words(document.querySelector('.fy-inbox-head')),
      requestsBox: document.querySelectorAll('[data-place-group="requests"], .fy-request-row, .fy-places__group').length,
      groups: [...document.querySelectorAll('[data-place-group]')].map(el => `${el.getAttribute('data-place-group')} "${words(el).slice(0, 40)}"`).join(' | '),
      heading: words(document.querySelector('.fy-places__heading')),
      rows: [...document.querySelectorAll('li.fy-inbox-row')].map(el => {
        const r = el.getBoundingClientRect();
        const title = el.querySelector('.fy-ask-row__title');
        const t = title?.getBoundingClientRect();
        return `"${words(title)}" ${String(n(r.height))} tall (title ${t === undefined ? '-' : String(n(t.height))}), "${words(el.querySelector('.fy-inbox-row__meta'))}", buttons ${el.querySelectorAll('button').length} (${[...el.querySelectorAll('button')].map(b => b.className.split(' ')[0] ?? '').join(', ')})`;
      }),
      alerts: [...document.querySelectorAll('[role="alert"]')].map(el => words(el)),
      status: [...document.querySelectorAll('.fy-places [role="status"]')].map(el => words(el)),
      vw: document.documentElement.clientWidth,
    };
  });

/** The clip from 12 px above the first row to 12 px under the last one (the first row is the first thing in the picture). */
const rowsOnly = async (page: Pg, _box: Box) => {
  const r = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('li.fy-inbox-row')].map(el => el.getBoundingClientRect());
    return { firstTop: rows[0]?.top ?? null, lastBottom: rows.at(-1)?.bottom ?? null, count: rows.length };
  });
  const m = await measure(page);
  if (r.firstTop === null || r.lastBottom === null) throw new Error('no Inbox rows');
  const top = r.firstTop - 12;
  const bottom = r.lastBottom + 12;
  note(
    `ROWSR6 rows ${String(r.count)} first top ${String(r.firstTop)} last bottom ${String(r.lastBottom)} | clip top ${String(top)} bottom ${String(bottom)} ${String(m.vw)}x${String(bottom - top)} | head "${m.head}" (hidden) requests boxes ${String(m.requestsBox)} groups ${m.groups} heading "${m.heading}" | ${m.rows.join(' || ')} | alerts ${JSON.stringify(m.alerts)} status ${JSON.stringify(m.status)}`,
  );
  return { x: 0, y: top, width: m.vw, height: bottom - top };
};

/** From 12 px above the page's one line to 12 px under the last row: the whole Inbox. */
const wholeInbox = async (page: Pg, _box: Box) => {
  const r = await page.evaluate(() => {
    const head = document.querySelector('.fy-inbox-head')?.getBoundingClientRect() ?? null;
    const rows = [...document.querySelectorAll('li.fy-inbox-row')].map(el => el.getBoundingClientRect());
    return { headTop: head?.top ?? null, headBottom: head?.bottom ?? null, lastBottom: rows.at(-1)?.bottom ?? null, count: rows.length };
  });
  const m = await measure(page);
  if (r.headTop === null || r.lastBottom === null) throw new Error('no Inbox head or rows');
  const top = r.headTop - 12;
  const bottom = r.lastBottom + 12;
  note(
    `INBOXR6 head ${String(r.headTop)}-${String(r.headBottom)} rows ${String(r.count)} last bottom ${String(r.lastBottom)} | clip top ${String(top)} bottom ${String(bottom)} ${String(m.vw)}x${String(bottom - top)} | head "${m.head}" requests boxes ${String(m.requestsBox)} groups ${m.groups} heading "${m.heading}" | ${m.rows.join(' || ')} | alerts ${JSON.stringify(m.alerts)} status ${JSON.stringify(m.status)}`,
  );
  return { x: 0, y: top, width: m.vw, height: bottom - top };
};

export const PIECES: readonly Piece[] = [
  {
    // Segment 6, third card: seven plugin approvals and nothing else, the first row at the top of the picture.
    // The scene's own line above the list is not shown: scene CSS takes it out and gives the list 28 px of plain page above
    // (12 px of page + 28 px = the first row at 40, so the 12 px of air are plain page).
    name: 's6-feat4-approve-r6-390',
    query: 'story=approve',
    selector: 'main.fy-places',
    widths: [390],
    css: 'main.fy-places > .fy-inbox-head{display:none !important}main.fy-places ul.fy-asks__rows{margin-top:28px !important}',
    clip: rowsOnly,
  },
  {
    // The spare: the same card WITH the Inbox's one line (Needs you 6, Updates, Later, Done) above six rows.
    name: 's6-feat4-approve-head-r6-390',
    query: 'story=approve6',
    selector: 'main.fy-places',
    widths: [390],
    clip: wholeInbox,
  },
];
