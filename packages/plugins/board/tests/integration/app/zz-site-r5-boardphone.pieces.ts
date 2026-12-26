/** Round 3, segment 8: the Board on a phone, one lane (Doing): whole lane chips, 12 px of air above them and 12 px under the last card. */
import type { Piece } from './zz-site-r5-piece-kit.ts';

const note = (line: string): void => {
  (globalThis as { __siteNote?: (line: string) => void }).__siteNote?.(line);
};

export const ENTRY = 'fixtures/zz-site-r5-boardphone-scene.tsx';

type Box = { x: number; y: number; width: number; height: number };
type Pg = Parameters<NonNullable<Piece['clip']>>[0];

/** The lane strip is scrolled so a run of WHOLE chips ends at the chosen lane; the cut chips at its two ends are covered by scene CSS. */
const phoneClip = async (page: Pg, _box: Box) => {
  const r = await page.evaluate(() => {
    const strip = document.querySelector('.fy-board-phone__strip');
    const panel = document.querySelector('.fy-board-phone__panel');
    const holder = document.querySelector('.fy-board-phone');
    if (!(strip instanceof HTMLElement) || !(panel instanceof HTMLElement) || !(holder instanceof HTMLElement))
      return null;
    const chips = [...strip.querySelectorAll<HTMLElement>('.fy-board-phone__chip')];
    const end = chips.findIndex(chip => chip.getAttribute('aria-selected') === 'true');
    if (end < 0) return null;
    // the strip's own room for chips: its width less its 12 px padding on each side
    const inner = strip.clientWidth - 24;
    let start = end;
    while (start > 0 && chips[end].offsetLeft + chips[end].offsetWidth - chips[start - 1].offsetLeft <= inner)
      start -= 1;
    // centred in the strip's own room
    const run = chips[end].offsetLeft + chips[end].offsetWidth - chips[start].offsetLeft;
    strip.scrollLeft = chips[start].offsetLeft - 12 - Math.max(0, (inner - run) / 2);
    const first = chips[start].getBoundingClientRect();
    const last = chips[end].getBoundingClientRect();
    const s = strip.getBoundingClientRect();
    const h = holder.getBoundingClientRect();
    const cards = [...panel.querySelectorAll('.fy-board-card')].map(card => card.getBoundingClientRect());
    const lowest = cards.at(-1);
    const vw = document.documentElement.clientWidth;
    const n = (value: number): number => Math.round(value * 10) / 10;
    // what draws at a point, innermost first (said in the measure file, so a stray line can be named)
    const probe = (x: number, y: number): string =>
      document
        .elementsFromPoint(x, y)
        .slice(0, 4)
        .map(el => {
          const cs = getComputedStyle(el);
          return `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}[z${cs.zIndex} L${cs.borderLeftWidth} ${cs.borderLeftColor} R${cs.borderRightWidth} ${cs.borderRightColor} B${cs.borderBottomWidth} ${cs.borderBottomColor}]`;
        })
        .join(' > ');
    const midY = s.top + s.height / 2;
    return {
      start,
      end,
      count: chips.length,
      text: chips
        .map(chip => `${chip.textContent ?? ''}@${String(Math.round(chip.getBoundingClientRect().left))}-${String(Math.round(chip.getBoundingClientRect().right))}`)
        .join(' '),
      firstLeft: first.left,
      chipTop: first.top,
      chipBottom: first.bottom,
      lastRight: last.right,
      stripTop: s.top,
      stripBottom: s.bottom,
      stripLeft: s.left,
      stripRight: s.right,
      holderTop: h.top,
      holderLeft: h.left,
      holderRight: h.right,
      cardTops: cards.map(card => n(card.top)),
      cardBottoms: cards.map(card => n(card.bottom)),
      cardLeft: cards.length === 0 ? 0 : Math.min(...cards.map(card => card.left)),
      cardRight: cards.length === 0 ? 0 : Math.max(...cards.map(card => card.right)),
      panelBottom: panel.getBoundingClientRect().bottom,
      needsYou: [...document.querySelectorAll('.fy-board-phone')].filter(el => /needs you/.test(el.textContent ?? '')).length,
      vw,
      probes: [
        `left x2 y+8: ${probe(2, s.top + 8)}`,
        `left x2 mid: ${probe(2, midY)}`,
        `right x vw-2 mid: ${probe(vw - 2, midY)}`,
        `right x vw-13 mid: ${probe(vw - 13, midY)}`,
        `above strip -4: ${probe(vw / 2, s.top - 4)}`,
        `above strip -9: ${probe(vw / 2, s.top - 9)}`,
        `under card +6: ${probe(vw / 2, (lowest?.bottom ?? s.bottom) + 6)}`,
      ],
    };
  });
  if (r === null || r.cardBottoms.length === 0) throw new Error('no lane strip');
  const lowestCard = r.cardBottoms.reduce((a, b) => Math.max(a, b), 0);
  const top = r.chipTop - 12;
  const bottom = lowestCard + 12;
  // The patches cover the strip's row from the picture's top to just above its bottom hairline (which stays whole under the chips).
  const patchTop = top - r.holderTop;
  const patchHeight = r.stripBottom - 1 - top;
  await page.addStyleTag({
    content:
      `.fy-board-phone{position:relative}` +
      `.fy-board-phone::before,.fy-board-phone::after{content:'';position:absolute;top:${String(patchTop)}px;height:${String(patchHeight)}px;background:var(--bg);z-index:5;pointer-events:none}` +
      `.fy-board-phone::before{left:${String(-r.holderLeft)}px;width:${String(r.firstLeft - 4)}px}` +
      `.fy-board-phone::after{left:${String(r.lastRight + 4 - r.holderLeft)}px;width:${String(r.vw - r.lastRight - 4)}px}`,
  });
  note(
    `PHONECLIP chips ${String(r.count)} shown ${String(r.start)}..${String(r.end)} :: ${r.text} | chipTop ${String(r.chipTop)} chipBottom ${String(r.chipBottom)} firstLeft ${String(r.firstLeft)} lastRight ${String(r.lastRight)} strip ${String(r.stripTop)}..${String(r.stripBottom)} x ${String(r.stripLeft)}..${String(r.stripRight)} holder top ${String(r.holderTop)} x ${String(r.holderLeft)}..${String(r.holderRight)} | cards tops ${r.cardTops.join(',')} bottoms ${r.cardBottoms.join(',')} x ${String(r.cardLeft)}..${String(r.cardRight)} panelBottom ${String(r.panelBottom)} needsYou ${String(r.needsYou)} vw ${String(r.vw)} | clip top ${String(top)} bottom ${String(bottom)} height ${String(bottom - top)} air above chips ${String(r.chipTop - top)} air under card ${String(bottom - lowestCard)} | probes: ${r.probes.join(' || ')}`,
  );
  return { x: 0, y: top, width: r.vw, height: bottom - top };
};

export const PIECES: readonly Piece[] = [
  {
    // The scene CSS gives the strip 16 px of room above it (page-coloured), turns its scroll-snap off; the clip starts 12 px above the chips.
    name: 's8-board-r5-390',
    query: 'phone=1&lane=doing',
    selector: '.fy-board-phone',
    widths: [390],
    height: 900,
    css: '.fy-board-phone__strip{scroll-snap-type:none !important;margin-top:16px !important}',
    clip: phoneClip,
  },
];
