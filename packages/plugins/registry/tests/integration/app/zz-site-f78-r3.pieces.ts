/** The FINAL segment 7 pictures (sharing), ROUND 3: the two Opus asked to be fixed (A1 "Every file, in full", A8 "One link to share"). */
import type { Page } from 'playwright-core';
import type { Piece } from './zz-site-f78-r3-piece-kit.ts';

export const ENTRY = 'fixtures/zz-site-f78-r3-s7-scene.tsx';

type Clip = { x: number; y: number; width: number; height: number };

/** The colour of the website's picture frame in its dark look (the page's own style sheet, `--appbg`). A picture whose ground is this colour
 * shows no block of its own inside that frame. The app's own dark sheet ground is a lighter grey. */
const FRAME_DARK = '#0b0b0c';

/** DARK LOOK ONLY: the sheet panel's ground becomes the website frame's colour (nothing else changes). Says what the app's own ground was. */
const frameGround = async (page: Page, name: string): Promise<void> => {
  const r = await page.evaluate(
    ([sheetName, dark]) => {
      const sheet = document.querySelector(`[data-registry-sheet="${sheetName}"]`) as HTMLElement;
      const dialog = sheet.closest('[role="dialog"]') as HTMLElement;
      const own = getComputedStyle(dialog).backgroundColor;
      const scheme = document.documentElement.dataset.theme ?? '';
      if (scheme.endsWith('dark')) dialog.style.setProperty('background-color', dark, 'important');
      return { own, scheme, after: getComputedStyle(dialog).backgroundColor };
    },
    [name, FRAME_DARK] as const,
  );
  console.log('GROUND ' + name + ' ' + JSON.stringify(r));
};

/** The sheet's own side padding is 10 px inside a 1 px edge. The picture is the whole panel width (a phone window is 390 px wide, so there is
 * nothing beyond it): 11 px of air at each side, with the panel's edge line and its focus ring made clear for the shot. Logs what it measured. */
const frame = async (page: Page, name: string): Promise<{ x: number; right: number }> => {
  const r = await page.evaluate(sheetName => {
    const sheet = document.querySelector(`[data-registry-sheet="${sheetName}"]`) as HTMLElement;
    const dialog = sheet.closest('[role="dialog"]') as HTMLElement;
    dialog.style.setProperty('border-color', 'transparent', 'important');
    // the panel's own ground lies under its (now clear) edge, so the edge is ground, never a see-through strip
    dialog.style.setProperty('background-clip', 'border-box', 'important');
    dialog.style.setProperty('outline', 'none', 'important');
    dialog.style.setProperty('box-shadow', 'none', 'important');
    // the hairline the sheet draws between its title and its scroll area lies 2 px under the top of the share-link picture: clear for the shot
    (document.querySelector(`[data-registry-sheet-body="${sheetName}"]`) as HTMLElement).style.setProperty('border-top-color', 'transparent', 'important');
    const s = sheet.getBoundingClientRect();
    const d = dialog.getBoundingClientRect();
    const body = (document.querySelector(`[data-registry-sheet-body="${sheetName}"]`) as HTMLElement).getBoundingClientRect();
    return {
      x: Math.max(0, Math.floor(d.left)),
      right: Math.min(document.documentElement.clientWidth, Math.ceil(d.right)),
      sheet: [s.left, s.right, s.top, s.bottom].map(Math.round),
      dialog: [d.left, d.right, d.top, d.bottom].map(Math.round),
      body: [body.left, body.right].map(Math.round),
      vw: document.documentElement.clientWidth,
      vh: window.innerHeight,
    };
  }, name);
  console.log('EDGE ' + name + ' ' + JSON.stringify(r));
  await page.waitForTimeout(200);
  return r;
};

/** ROUND 3 (A1): for the shot the sheet's scroll area and its height ceiling are opened (nothing is added, hidden or rewritten), so the whole
 * review is painted whatever the window height; the shot is a crop in page coordinates. The gap after the review is made wider, so the block
 * that follows it in the real sheet is outside the picture's 12 px of air. */
const openSheet = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const body = document.querySelector('[data-review-body]') as HTMLElement;
    for (let el: HTMLElement | null = body; el !== null; el = el.parentElement) {
      if (el === document.body || el === document.documentElement) continue;
      el.style.setProperty('overflow', 'visible', 'important');
      el.style.setProperty('max-height', 'none', 'important');
    }
    // the review's own parent (the sheet's column) and every block after the review: a wider gap, so the next block is outside the picture's air
    const parent = body.parentElement as HTMLElement | null;
    if (parent !== null) parent.style.setProperty('row-gap', '56px', 'important');
    for (let el = body.nextElementSibling; el !== null; el = el.nextElementSibling)
      (el as HTMLElement).style.setProperty('margin-top', '56px', 'important');
  });
  await page.waitForTimeout(500);
};

const shareLink = async (page: Page): Promise<void> => {
  await page.locator('[data-download-make]').click();
  await page.waitForSelector('[data-download-qr] svg');
  await page.waitForTimeout(500);
};

/** Only the made link: its first line, the two buttons, the shown-once sentence and the QR, 12 px of air above the first line and under the QR. */
const linkClip = async (page: Page): Promise<Clip> => {
  const f = await frame(page, 'download-link');
  const r = await page.evaluate(() => {
    const result = (document.querySelector('[data-download-result]') as HTMLElement).getBoundingClientRect();
    const svg = (document.querySelector('[data-download-qr] svg') as SVGSVGElement).getBoundingClientRect();
    return { top: result.top, svgBottom: svg.bottom, svgTop: svg.top, first: (document.querySelector('[data-download-result] > p') as HTMLElement).textContent };
  });
  console.log('LINK ' + JSON.stringify(r));
  const y = Math.floor(r.top - 12);
  return { x: f.x, y, width: f.right - f.x, height: Math.ceil(r.svgBottom + 12) - y };
};

export const PIECES: readonly Piece[] = [
  {
    name: 's7-feat1-share-link-r3',
    query: 'piece=make-link',
    selector: '[data-registry-sheet="download-link"]',
    shot: '[data-download-result]',
    widths: [390],
    prep: async page => {
      await shareLink(page);
      await frameGround(page, 'download-link');
    },
    clip: linkClip,
  },
  {
    // ROUND 3 (A1): from 12 px above "WHAT THIS BRINGS, IN FULL" to 12 px under the trim.sh panel; SKILL.md and trim.sh whole. The app's own ground.
    name: 's7-feat2-every-file-r3',
    query: 'piece=review-skill',
    selector: '[data-review-body]',
    widths: [390],
    height: 2600,
    prep: openSheet,
    clip: async (page): Promise<Clip> => {
      const f = await frame(page, 'public-install');
      const r = await page.evaluate(() => {
        const round = (b: DOMRect): number[] => [b.left, b.top, b.right, b.bottom].map(Math.round);
        const body = document.querySelector('[data-review-body]') as HTMLElement;
        const heading = body.querySelector('h4') as HTMLElement;
        const files = [...body.querySelectorAll('[data-review-file]')];
        const last = files[files.length - 1] as HTMLElement;
        return {
          headingTop: heading.getBoundingClientRect().top,
          heading: heading.textContent,
          lastBottom: last.getBoundingClientRect().bottom,
          files: files.map(file => `${String((file as HTMLElement).getAttribute('data-review-file'))} ${JSON.stringify(round((file as HTMLElement).getBoundingClientRect()))}`),
          next: body.nextElementSibling === null ? null : round(body.nextElementSibling.getBoundingClientRect()),
          sheetName: (document.querySelector('[data-registry-sheet]') as HTMLElement).getAttribute('data-registry-sheet'),
        };
      });
      console.log('EVERY ' + JSON.stringify(r));
      const y = Math.floor(r.headingTop - 12);
      return { x: f.x, y, width: f.right - f.x, height: Math.ceil(r.lastBottom + 12) - y };
    },
  },
  {
    // the same picture on the website frame's colour in the dark look (so it matches "One link to share" beside it in a row); spare
    name: 's7-feat2-every-file-r3-frame',
    query: 'piece=review-skill',
    selector: '[data-review-body]',
    widths: [390],
    height: 2600,
    prep: async page => {
      await openSheet(page);
      await frameGround(page, 'public-install');
    },
    clip: async (page): Promise<Clip> => {
      const f = await frame(page, 'public-install');
      const r = await page.evaluate(() => {
        const body = document.querySelector('[data-review-body]') as HTMLElement;
        const heading = body.querySelector('h4') as HTMLElement;
        const files = [...body.querySelectorAll('[data-review-file]')];
        return { headingTop: heading.getBoundingClientRect().top, lastBottom: (files[files.length - 1] as HTMLElement).getBoundingClientRect().bottom };
      });
      const y = Math.floor(r.headingTop - 12);
      return { x: f.x, y, width: f.right - f.x, height: Math.ceil(r.lastBottom + 12) - y };
    },
  },
];
