/** Round 4, segments 6 and 8: the one Inbox at the new base. Each picture starts 12 px above its first whole block and ends 12 px under its last one; nothing is hidden with CSS. */
import type { Piece } from './zz-site-r5-piece-kit.ts';

const note = (line: string): void => {
  (globalThis as { __siteNote?: (line: string) => void }).__siteNote?.(line);
};

export const ENTRY = 'fixtures/zz-site-r5-inbox-scene.tsx';

type Box = { x: number; y: number; width: number; height: number };
type Pg = Parameters<NonNullable<Piece['clip']>>[0];

/** Measures the page once, so the measure file says what was drawn. */
const measure = (page: Pg) =>
  page.evaluate(() => {
    const n = (value: number): number => Math.round(value * 10) / 10;
    const rect = (selector: string): DOMRect | null => document.querySelector(selector)?.getBoundingClientRect() ?? null;
    const box = (r: DOMRect | null): string => (r === null ? 'none' : `${String(n(r.left))},${String(n(r.top))}-${String(n(r.right))},${String(n(r.bottom))}`);
    const line = (selector: string): string[] => [...document.querySelectorAll(selector)].map(el => (el.textContent ?? '').replace(/\s+/gu, ' ').trim());
    return {
      head: box(rect('.fy-inbox-head')),
      headText: (document.querySelector('.fy-inbox-head')?.textContent ?? '').replace(/\s+/gu, ' ').trim(),
      filters: [...document.querySelectorAll('[data-inbox-filter]')].map(el => `${el.getAttribute('data-inbox-filter')}:${el.getAttribute('aria-pressed')}:${el.textContent ?? ''}`).join(' | '),
      tools: [...document.querySelectorAll('.fy-inbox-head > :not(.fy-inbox-head__filters)')].map(el => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${el.getAttribute('aria-label') ?? ''}" ${String(Math.round(el.getBoundingClientRect().width))}x${String(Math.round(el.getBoundingClientRect().height))}`).join(' | '),
      requests: box(rect('[data-place-group="requests"]')),
      requestRows: line('.fy-request-row'),
      requestButtons: [...document.querySelectorAll('[data-request-open]')].map(el => el.textContent ?? ''),
      heading: (document.querySelector('.fy-places__heading')?.textContent ?? '').replace(/\s+/gu, ' ').trim(),
      rows: [...document.querySelectorAll('li.fy-inbox-row')].map(el => {
        const r = el.getBoundingClientRect();
        return `"${(el.textContent ?? '').replace(/\s+/gu, ' ').trim()}" ${String(n(r.height))} tall, buttons ${el.querySelectorAll('button').length} (${[...el.querySelectorAll('button')].map(b => `${b.className.split(' ')[0] ?? ''}:${b.getAttribute('aria-label') ?? b.textContent ?? ''}`).join(', ')}), answer ${el.querySelector('[data-row-answer]')?.textContent ?? '-'}`;
      }),
      alerts: line('[role="alert"]'),
      status: line('.fy-places [role="status"]'),
      vw: document.documentElement.clientWidth,
    };
  });

/** From 12 px above the page's one line to 12 px under the last agenda row: the whole Inbox. */
const wholeInbox = async (page: Pg, box: Box) => {
  const r = await page.evaluate(() => {
    const head = document.querySelector('.fy-inbox-head')?.getBoundingClientRect() ?? null;
    const rows = [...document.querySelectorAll('li.fy-inbox-row')].map(el => el.getBoundingClientRect());
    return { headTop: head?.top ?? null, lastBottom: rows.at(-1)?.bottom ?? null, count: rows.length };
  });
  const m = await measure(page);
  if (r.headTop === null || r.lastBottom === null) throw new Error('no Inbox head or rows');
  const top = r.headTop - 12;
  const bottom = r.lastBottom + 12;
  note(
    `INBOXR5 head ${String(r.headTop)} rows ${String(r.count)} last bottom ${String(r.lastBottom)} | clip top ${String(top)} bottom ${String(bottom)} ${String(m.vw)}x${String(bottom - top)} | head box ${m.head} "${m.headText}" filters ${m.filters} tools ${m.tools} | requests ${m.requests} rows ${m.requestRows.join(' / ')} buttons ${m.requestButtons.join(',')} | heading "${m.heading}" | rows ${m.rows.join(' || ')} | alerts ${JSON.stringify(m.alerts)} status ${JSON.stringify(m.status)}`,
  );
  return { x: 0, y: top, width: m.vw, height: bottom - top };
};

/** The agenda rows alone (a spare): 12 px of plain page above the first row and under the last one. */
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
    `ROWSR5 rows ${String(r.count)} first top ${String(r.firstTop)} last bottom ${String(r.lastBottom)} | clip top ${String(top)} bottom ${String(bottom)} ${String(m.vw)}x${String(bottom - top)} | head "${m.headText}" | rows ${m.rows.join(' || ')} | alerts ${JSON.stringify(m.alerts)} status ${JSON.stringify(m.status)}`,
  );
  return { x: 0, y: top, width: m.vw, height: bottom - top };
};

export const PIECES: readonly Piece[] = [
  {
    // The whole Inbox: the one line (Needs you 5, Updates, Later, Done, the search icon, "…"), the Requests group, the heading, three agenda rows.
    name: 's8-main-agenda-r5-390',
    query: 'story=agenda',
    selector: 'main.fy-places',
    widths: [390],
    clip: wholeInbox,
  },
  {
    // Segment 6, third card: the one Inbox with two plugin approvals and nothing else (no Request, so no tinted group and no second heading).
    name: 's6-feat4-approve-r5-390',
    query: 'story=approve',
    selector: 'main.fy-places',
    widths: [390],
    clip: wholeInbox,
  },
  {
    // The spare: the two approval rows alone.
    name: 's6-feat4-approve-rows-r5-390',
    query: 'story=approve',
    selector: 'main.fy-places',
    widths: [390],
    css: 'main.fy-places > .fy-inbox-head{display:none !important}main.fy-places ul.fy-asks__rows{margin-top:28px !important}',
    clip: rowsOnly,
  },
];
