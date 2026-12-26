/** Round 4, segment 8: ONE OPENED item of the Inbox (the real `AskPage` with the real message box in its slot), whole, 12 px of air around it.
 * The item fills the place it is given, so the picture is shot at several heights; the one that is as tall as the list picture is the picture. */
import type { Piece } from './zz-site-r5-piece-kit.ts';

const note = (line: string): void => {
  (globalThis as { __siteNote?: (line: string) => void }).__siteNote?.(line);
};

export const ENTRY = 'fixtures/zz-site-r5-open-scene.tsx';

type Box = { x: number; y: number; width: number; height: number };
type Pg = Parameters<NonNullable<Piece['clip']>>[0];

/** The whole place (what an element screenshot would take), after measuring what the page drew. */
const whole = async (page: Pg, box: Box) => {
  // The message box is drawn only once the whole item was read.
  await page.waitForSelector("[data-ask-reply] .fy-composer", { timeout: 10_000 });
  const m = await page.evaluate(() => {
    const n = (value: number): number => Math.round(value * 10) / 10;
    const r = (selector: string): DOMRect | null => document.querySelector(selector)?.getBoundingClientRect() ?? null;
    const text = (selector: string): string =>
      [...document.querySelectorAll(selector)]
        .map(el => (el.textContent ?? '').replace(/\s+/gu, ' ').trim())
        .join(' / ');
    const sheet = document.querySelector('.fy-ask-sheet');
    return {
      head: text('.fy-ask-head'),
      headBox: r('.fy-ask-head')?.height ?? null,
      state: text('.fy-ask-state'),
      parts: [...document.querySelectorAll('.fy-ask-part')].map(el => `${el.querySelector('.fy-ask-part__label')?.textContent ?? ''}: "${(el.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 160)}" h${String(n(el.getBoundingClientRect().height))}`).join(' || '),
      need: (document.querySelector('.fy-ask-need')?.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 300),
      answers: [...document.querySelectorAll('.fy-ask-page__answers .kt-btn')].map(el => `${el.textContent ?? ''}${el.getAttribute('data-variant') ?? ''}`),
      sheetScroll: sheet === null ? null : `${String(sheet.scrollHeight)}/${String(sheet.clientHeight)}`,
      sheetBox: r('.fy-ask-sheet'),
      replyBox: r('.fy-ask-reply'),
      composer: document.querySelector('.fy-composer')?.getAttribute('data-composer-layout') ?? '-',
      placeholder: document.querySelector('.fy-ask-reply textarea')?.getAttribute('placeholder') ?? document.querySelector('.fy-ask-reply [contenteditable]')?.getAttribute('data-placeholder') ?? '-',
      replyText: (document.querySelector('.fy-ask-reply')?.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 200),
      alerts: text('[role="alert"]'),
      lines: text('.fy-ask-sheet > .fy-ask-page__line, .fy-ask-page__meta'),
      pageText: (document.querySelector('[data-ask-page]')?.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 500),
      vh: document.documentElement.clientHeight,
      vw: document.documentElement.clientWidth,
    };
  });
  note(
    `OPENR5 vh ${String(m.vh)} box ${String(Math.round(box.width))}x${String(Math.round(box.height))} | head "${m.head}" h${String(m.headBox)} state "${m.state}" | parts ${m.parts} | need "${m.need}" answers ${m.answers.join(' | ')} | sheet scroll/client ${String(m.sheetScroll)} sheet ${m.sheetBox === null ? 'none' : `${String(Math.round(m.sheetBox.top))}-${String(Math.round(m.sheetBox.bottom))}`} reply ${m.replyBox === null ? 'none' : `${String(Math.round(m.replyBox.top))}-${String(Math.round(m.replyBox.bottom))}`} composer ${m.composer} placeholder "${m.placeholder}" reply text "${m.replyText}" | lines "${m.lines}" alerts ${JSON.stringify(m.alerts)} | page "${m.pageText}"`,
  );
  return { x: box.x, y: box.y, width: box.width, height: box.height };
};

const HEIGHTS = [502];

export const PIECES: readonly Piece[] = HEIGHTS.map(height => ({
  name: `s8-main-opened-r5-390-h${String(height)}-take`,
  query: '',
  selector: '[data-site="open"]',
  widths: [390],
  height,
  clip: whole,
}));
