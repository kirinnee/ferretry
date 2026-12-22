/**
 * THE PACK VIEW in a real browser, on a phone and a desktop, in light and dark, over a fake client
 * (`fixtures/pack-view-scene.tsx`): the real panel and the stylesheet that ships; no daemon, fake data only.
 *
 * It checks what a screenshot is for: nothing scrolls sideways, every card is whole, two cards never overlap, a big pack
 * (60 live, 300 ended) is bounded and says how many it holds back, and the last-report sheet opens. Set
 * `FY_PACK_VIEW_SHOTS_DIR` to keep `<viewport>-<scheme>-<view>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PACK_VIEW_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-pack-view-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/pack-view-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  browser = await sharedChromium();
  const { css, js } = await build();
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, panel: 1_040, phone: false },
  { name: '390', width: 390, height: 844, panel: 390, phone: true },
] as const;

const open = async (
  viewport: (typeof VIEWPORTS)[number],
  scheme: 'light' | 'dark',
  pack: 'mockup' | 'reading' | 'big' | 'empty' | 'crowded',
  width: number = viewport.panel,
  style = '',
  touch: boolean = viewport.phone,
) => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: scheme,
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: touch,
    isMobile: viewport.phone,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  await tab.goto(
    `${origin}/?theme=studio-${scheme}&pack=${pack}&w=${width}${style === '' ? '' : `&style=${style}&mode=${scheme}`}`,
  );
  await tab.waitForSelector('[data-pack-summary]');
  await tab.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  return { context, tab };
};

const shoot = async (
  tab: Awaited<ReturnType<typeof open>>['tab'],
  name: string,
  viewport: (typeof VIEWPORTS)[number],
) => {
  if (shotsDir === '') return;
  // The shell's body is its own scroller, so size the window to the content (as the Settings test does) to paint all of it.
  const height = await tab.evaluate(() =>
    Math.max(
      document.documentElement.scrollHeight,
      document.body.scrollHeight,
      document.getElementById('root')?.scrollHeight ?? 0,
    ),
  );
  await tab.setViewportSize({ width: viewport.width, height: Math.min(height, 6_000) });
  await tab.screenshot({ path: join(shotsDir, name) });
};

/** The style packs a control must keep its size in: every one the shell ships, Retro and Accessible among them. */
const STYLES = [
  'accessible',
  'antiposh',
  'briefing',
  'exaggerated',
  'geist',
  'genz',
  'glass',
  'hud',
  'lucid',
  'mission',
  'neo',
  'neumorphism',
  'pixel',
  'raw',
  'retro',
  'studio',
  'swiss',
] as const;

const controlHeights = async (tab: Awaited<ReturnType<typeof open>>['tab']): Promise<number[]> =>
  await tab
    .locator('.fy-pk-tool')
    .evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().height)));

/** A big tree opens at a readable size (0.7 or more) with the lead's card whole inside the canvas. */
const expectReadableOpening = async (tab: Awaited<ReturnType<typeof open>>['tab']): Promise<void> => {
  const opening = await tab.evaluate(() => {
    const layer = document.querySelector('.fy-pk-layer') as HTMLElement;
    const lead = document.querySelector('[data-pack-node="f-mara"]') as HTMLElement;
    const frame = document.querySelector('.fy-pk-canvas') as HTMLElement;
    const matrix = new DOMMatrix(getComputedStyle(layer).transform);
    const a = lead.getBoundingClientRect();
    const f = frame.getBoundingClientRect();
    return {
      scale: matrix.a,
      inside: a.left >= f.left && a.right <= f.right && a.top >= f.top && a.bottom <= f.bottom,
    };
  });
  expect(opening.scale).toBeGreaterThanOrEqual(0.7);
  expect(opening.inside, 'the lead is in view').toBe(true);
};

/** The ledger needs no sideways scroll (every column, the cost last, is whole), and no short name on a card ends in an ellipsis. */
const expectLedgerAndCardsWhole = async (tab: Awaited<ReturnType<typeof open>>['tab']): Promise<void> => {
  const fit = await tab.evaluate(() => {
    const ledger = document.querySelector('[data-pack-ledger]') as HTMLElement;
    const names = [...document.querySelectorAll<HTMLElement>('[data-pack-node] .fy-pk-l1 b')].filter(
      name => (name.textContent ?? '').length <= 8,
    );
    return {
      overflow: ledger.scrollWidth - ledger.clientWidth,
      cut: names.filter(name => name.scrollWidth > name.clientWidth).map(name => name.textContent),
    };
  });
  expect(fit.overflow, 'the ledger fits its column').toBeLessThanOrEqual(0);
  expect(fit.cut, 'a short name is never cut on a card').toEqual([]);
};

const sideways = async (tab: Awaited<ReturnType<typeof open>>['tab']): Promise<number> =>
  await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Width x scheme: a default run takes the first phone-light and desktop-dark cell, FY_VISUAL_GRID=full all four. */
const GRID = VIEWPORTS.flatMap(viewport =>
  (['light', 'dark'] as const).map(scheme => ({ viewport, width: viewport.width, scheme })),
);

/** Styles: Accessible (the largest controls) on a phone and Retro (the smallest) on a desktop by default; every style under FY_VISUAL_GRID=full. */
const STYLE_ROWS = [
  ...STYLES.map(style => ({ style, width: 390, scheme: 'light' })),
  ...['retro', ...STYLES.filter(style => style !== 'retro')].map(style => ({ style, width: 1_280, scheme: 'dark' })),
];
const SAMPLED_STYLES = [...new Set(cells(STYLE_ROWS, { sample: ['style'] }).map(row => row.style))];

describe('the Pack view', () => {
  for (const { viewport, scheme } of cells(GRID))
    it(`draws the five-ferret pack whole, with no sideways scroll (${viewport.name}, ${scheme})`, async () => {
      const { context, tab } = await open(viewport, scheme, 'mockup');
      try {
        const text = (await tab.evaluate(() => document.body.innerText)).toLowerCase();
        for (const word of [
          '5 ferrets',
          '$0.70',
          'ledger',
          'last reported',
          'state changes',
          'i need your call',
          'tobi’s #3874: ci failing',
        ])
          expect(text).toContain(word);
        expect(await sideways(tab), 'the page does not scroll sideways').toBeLessThanOrEqual(0);
        if (viewport.phone) {
          expect(await tab.locator('[data-pack-list] [data-pack-row]').count()).toBe(5);
          expect(await tab.locator('[data-pack-canvas]').count()).toBe(0);
        } else {
          expect(await tab.locator('[data-pack-node]').count()).toBe(5);
          const boxes = await tab.evaluate(() =>
            [...document.querySelectorAll('[data-pack-node]')].map(node => {
              const r = node.getBoundingClientRect();
              return { id: (node as HTMLElement).dataset.packNode, l: r.left, t: r.top, r: r.right, b: r.bottom };
            }),
          );
          for (const a of boxes)
            for (const b of boxes)
              if ((a.id ?? '') < (b.id ?? ''))
                expect(a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t, `${a.id} and ${b.id} do not overlap`).toBe(
                  true,
                );
          await tab.hover('[data-pack-node="f-wren"]');
          await tab.waitForSelector('[data-pack-tip]');
        }
        await shoot(tab, `${viewport.name}-${scheme}-pack.png`, viewport);
      } finally {
        await context.close();
      }
    });

  it('opens the last-report sheet from a row on a phone, with Open chat and Reply', async () => {
    const phone = VIEWPORTS[1];
    const { context, tab } = await open(phone, 'light', 'mockup');
    try {
      await tab.locator('[data-pack-list] [data-pack-row="f-wren"] .fy-pk-prow-main').click({ button: 'right' });
      await tab.waitForSelector('[data-pack-sheet="f-wren"]');
      const buttons = await tab.locator('.fy-pk-sheet-actions button').allInnerTexts();
      expect(buttons).toEqual(['Open chat', 'Reply']);
      // The sheet is fixed to the window, so it is shot at the window's own size.
      await settled(tab); // the sheet slides in
      if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, '390-light-sheet.png') });
    } finally {
      await context.close();
    }
  });

  for (const viewport of VIEWPORTS)
    it(`bounds a pack of 60 live and 300 ended ferrets and says how many it holds back (${viewport.name})`, async () => {
      const { context, tab } = await open(viewport, 'light', 'big');
      try {
        expect(await tab.locator('[data-pack-hide-ended]').innerText()).toBe('Show 300 ended');
        expect(await tab.locator('[data-pack-list] [data-pack-row]').count()).toBe(60);
        expect(await tab.locator('[data-pack-held="list"]').innerText()).toContain('more ferrets not shown');
        expect(await sideways(tab)).toBeLessThanOrEqual(0);
        await shoot(tab, `${viewport.name}-light-big-list.png`, viewport);
        if (!viewport.phone) {
          await tab.locator('[data-pack-switch] button', { hasText: 'Tree' }).click();
          await tab.waitForSelector('[data-pack-node]');
          expect(await tab.locator('[data-pack-node]').count()).toBe(61);
          await expectReadableOpening(tab);
          await shoot(tab, `${viewport.name}-light-big-tree.png`, viewport);
          await tab.locator('[data-pack-hide-ended]').click();
          expect(await tab.locator('[data-pack-hide-ended]').innerText()).toBe('Hide ended');
          await tab.waitForFunction(() => document.querySelectorAll('[data-pack-node]').length === 150);
          expect(await tab.locator('[data-pack-held="canvas"]').innerText()).toContain('211 more ferrets not shown');
          await shoot(tab, `${viewport.name}-light-big-tree-ended-shown.png`, viewport);
        }
      } finally {
        await context.close();
      }
    });

  it('keeps the summary to one line at 1280 and the states on one line on a phone, needs-you first, with compact controls', async () => {
    for (const viewport of VIEWPORTS) {
      const { context, tab } = await open(viewport, 'light', 'big');
      try {
        const lines = await tab.evaluate(() => {
          const summary = document.querySelector('[data-pack-summary]') as HTMLElement;
          const counts = document.querySelector('[data-pack-counts]') as HTMLElement;
          const spans = [...counts.children] as HTMLElement[];
          return {
            summary: summary.getBoundingClientRect().height,
            countsTop: new Set(spans.map(span => Math.round(span.getBoundingClientRect().top))).size,
            first: spans[0]?.textContent ?? '',
          };
        });
        if (viewport.phone) expect(lines.countsTop, 'the states share one line').toBe(1);
        else expect(lines.summary, 'one line of facts and controls').toBeLessThanOrEqual(44);
        expect(await controlHeights(tab)).toEqual(
          await tab.locator('.fy-pk-tool').evaluateAll(nodes => nodes.map(() => 28)),
        );
      } finally {
        await context.close();
      }
    }
    const { context, tab } = await open(VIEWPORTS[1], 'light', 'mockup');
    try {
      const counts = await tab.locator('[data-pack-counts] > span').allInnerTexts();
      expect(counts[0]).toBe('1 needs you');
      expect(await tab.locator('[data-pack-price-note]').innerText()).toContain('~ the cost so far, still at work');
      const lineCount = await tab.locator('[data-pack-counts]').evaluate(node => {
        const spans = [...node.children] as HTMLElement[];
        return new Set(spans.map(span => Math.round(span.getBoundingClientRect().top))).size;
      });
      const rects = await tab.locator('[data-pack-summary] *').evaluateAll(nodes =>
        nodes.map(n => {
          const b = n.getBoundingClientRect();
          return `${n.className}:${Math.round(b.left)}-${Math.round(b.right)}@${Math.round(b.top)}`;
        }),
      );
      expect(lineCount, rects.join(' | ')).toBe(1);
    } finally {
      await context.close();
    }
  });

  // THE CONTROLS KEEP THEIR SIZE IN EVERY STYLE: a style may bevel, border or shadow a control, never shrink its hit area below 24 px.
  for (const style of SAMPLED_STYLES)
    it(`draws the summary controls 28 px tall, never under 24, in the ${style} style`, async () => {
      for (const viewport of VIEWPORTS) {
        const { context, tab } = await open(viewport, 'light', 'big', viewport.panel, style);
        try {
          const boxes = await tab.locator('.fy-pk-tool').evaluateAll(nodes =>
            nodes.map(node => {
              const r = node.getBoundingClientRect();
              return { h: Math.round(r.height * 10) / 10, w: r.width };
            }),
          );
          // The pack really is applied (else this proves nothing): its own control height is on the root.
          const own = await tab.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue('--control-h-desktop').trim(),
          );
          if (style === 'lucid') expect(own).toBe('36px');
          if (style === 'mission') expect(own).toBe('26px');
          expect(own).not.toBe('');
          expect(boxes.length).toBeGreaterThanOrEqual(1);
          for (const box of boxes) {
            expect(box.h, `${style} ${viewport.name}: height`).toBeGreaterThanOrEqual(24);
            expect(box.h, `${style} ${viewport.name}: compact`).toBeLessThanOrEqual(30);
            expect(box.w).toBeGreaterThanOrEqual(24);
          }
        } finally {
          await context.close();
        }
      }
    });

  it('shows the cost of a ferret still at work with a ~, and a finished one without', async () => {
    const { context, tab } = await open(VIEWPORTS[0], 'light', 'mockup');
    try {
      expect(await tab.locator('[data-pack-summary]').innerText()).toContain('~$19.53');
      const marks = await tab
        .locator('[data-pack-ledger] [data-cost]')
        .evaluateAll(nodes => nodes.map(node => `${(node as HTMLElement).dataset.cost}:${node.textContent}`));
      expect(marks).toContain('running:~$5.98');
      expect(marks).toContain('final:$0.70');
      await expectLedgerAndCardsWhole(tab);
      await shoot(tab, '1280-light-priced.png', VIEWPORTS[0]);
    } finally {
      await context.close();
    }
  });

  for (const viewport of VIEWPORTS)
    it(`says why a session is pending, part-read, unreadable or only a floor, and never draws 0 (${viewport.name})`, async () => {
      const { context, tab } = await open(viewport, 'light', 'reading');
      try {
        expect(await sideways(tab)).toBeLessThanOrEqual(0);
        const note = await tab
          .locator(viewport.phone ? '[data-pack-price-note]' : '[data-pack-ledger-note]')
          .innerText();
        for (const sentence of [
          'Usage has not read this session yet',
          'Usage has read about 40% of this transcript so far.',
          'Its transcript could not be read',
          'No rate for gpt-6.2-sol on 2 of its calls.',
        ])
          expect(note).toContain(sentence);
        expect(await tab.locator('[data-pack-summary]').innerText()).toContain('≥');
        if (!viewport.phone) await expectLedgerAndCardsWhole(tab);
        await shoot(tab, `${viewport.name}-light-reading.png`, viewport);
      } finally {
        await context.close();
      }
    });

  it('says plainly that a lead with no sub-ferrets has none', async () => {
    const { context, tab } = await open(VIEWPORTS[0], 'light', 'empty');
    try {
      expect(await tab.locator('[data-pack-empty]').innerText()).toContain('has no sub-ferrets yet');
    } finally {
      await context.close();
    }
  });

  // A REAL TWO-CONTACT GESTURE (the browser's own touch pipeline, through the DevTools protocol), starting ON A CARD: the page must
  // lose nothing it still needs and the tree must pan and zoom; a lone tap on a card still opens its chat.
  it('pans and zooms with two real fingers that start on cards, and a tap on a card still opens it', async () => {
    const { context, tab } = await open(VIEWPORTS[0], 'light', 'mockup', VIEWPORTS[0].panel, '', true);
    try {
      const cdp = await context.newCDPSession(tab);
      const centre = async (id: string) => {
        const box = await tab.locator(`[data-pack-node="${id}"]`).boundingBox();
        if (box === null) throw new Error(`no card ${id}`);
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };
      const first = await centre('f-tobi');
      const second = await centre('f-wren');
      const scale = async () => Number(await tab.locator('[data-pack-canvas]').getAttribute('data-scale'));
      const layer = async () =>
        await tab.locator('.fy-pk-layer').evaluate(node => (node as HTMLElement).style.transform);
      const touch = async (
        type: 'touchStart' | 'touchMove' | 'touchEnd',
        points: readonly { x: number; y: number }[],
      ) =>
        await cdp.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: points.map((point, id) => ({ x: point.x, y: point.y, id })),
        });
      const scaleBefore = await scale();
      const layerBefore = await layer();
      await touch('touchStart', [first, second]);
      // Spread the fingers apart and move them down in small steps, as a hand does.
      for (let step = 1; step <= 8; step += 1)
        await touch('touchMove', [
          { x: first.x - step * 6, y: first.y + step * 4 },
          { x: second.x + step * 6, y: second.y + step * 4 },
        ]);
      await touch('touchEnd', []);
      expect(await scale(), 'two fingers on cards zoom the tree').toBeGreaterThan(scaleBefore);
      expect(await layer(), 'and pan it').not.toBe(layerBefore);
      // The gesture's tail did not open a chat (no "not linked" note); a tap a moment later does.
      expect(await tab.locator('[data-pack-unlinked]').count()).toBe(0);
      await tab.waitForTimeout(500);
      const target = await centre('f-ines');
      await touch('touchStart', [target]);
      await touch('touchEnd', []);
      await tab.locator('[data-pack-unlinked]').waitFor({ state: 'visible', timeout: 5_000 });
    } finally {
      await context.close();
    }
  });

  it('lays out in the middle width (a 700 px column) without sideways scroll', async () => {
    const { context, tab } = await open(VIEWPORTS[0], 'dark', 'mockup', 700);
    try {
      expect(await tab.locator('[data-pack-panel]').getAttribute('data-layout')).toBe('mid');
      expect(await sideways(tab)).toBeLessThanOrEqual(0);
      await shoot(tab, '700-dark-pack.png', VIEWPORTS[0]);
    } finally {
      await context.close();
    }
  });

  it('lets one finger scroll the page over the tree: the canvas leaves vertical and horizontal panning to the browser', async () => {
    const { context, tab } = await open(VIEWPORTS[0], 'light', 'mockup');
    try {
      const action = await tab.locator('[data-pack-canvas]').evaluate(node => getComputedStyle(node).touchAction);
      expect(action).toBe('pan-x pan-y');
    } finally {
      await context.close();
    }
  });

  // A PHONE WITH THE MOST COUNTS IT IS ASKED TO HOLD: 12 need you, 48 work, 7 at the prompt, 312 done, ended shown, and the first
  // ferret has a name no row has room for. Nothing may leave the panel, and what a person acts on stays whole.
  for (const scheme of ['light', 'dark'] as const)
    it(`keeps every count, name and row detail inside the panel on a phone with crowded counts and a longest name (${scheme})`, async () => {
      const { context, tab } = await open(VIEWPORTS[1], scheme, 'crowded');
      try {
        await tab.locator('[data-pack-hide-ended]').click();
        expect(await tab.locator('[data-pack-hide-ended]').innerText()).toBe('Hide ended');
        const counts = await tab.locator('[data-pack-counts] > span').allInnerTexts();
        expect(counts.map(text => text.trim())).toEqual(['12 needs you', '48 working', '7 at prompt', '312 done']);
        expect(await sideways(tab), 'the page does not scroll sideways').toBeLessThanOrEqual(0);
        const strays = await tab.evaluate(() => {
          const panel = (document.querySelector('[data-pack-panel]') as HTMLElement).getBoundingClientRect();
          const out: string[] = [];
          const scope = '[data-pack-summary] *, [data-pack-list] .fy-pk-prow *, .fy-pk-feed li *, .fy-pk-log li *';
          for (const node of document.querySelectorAll<HTMLElement>(scope)) {
            const box = node.getBoundingClientRect();
            if (box.width === 0 || box.height === 0) continue;
            // A name may be cut by an ellipsis (its box stays inside); nothing may poke out of the panel.
            if (box.left < panel.left - 0.5 || box.right > panel.right + 0.5)
              out.push(`${node.className || node.tagName}: ${Math.round(box.left)}..${Math.round(box.right)}`);
          }
          return out;
        });
        expect(strays, 'every part of the summary and of a row is inside the panel').toEqual([]);
        const long = await tab.evaluate(() => {
          const row = document.querySelector('[data-pack-list] [data-pack-row="f-n0"]') as HTMLElement;
          const name = row.querySelector('.fy-pk-prow-a b') as HTMLElement;
          const box = (selector: string) => (row.querySelector(selector) as HTMLElement).getBoundingClientRect();
          const panel = (document.querySelector('[data-pack-panel]') as HTMLElement).getBoundingClientRect();
          return {
            cut: name.scrollWidth > name.clientWidth,
            title: name.title,
            modelRight: box('.fy-pk-model').right,
            costRight: box('.fy-pk-prow-cost').right,
            replyRight: box('.fy-pk-reply').right,
            panelRight: panel.right,
            chipVisible: box('.fy-pk-chip').width > 0,
          };
        });
        expect(long.cut, 'the longest name ends in an ellipsis').toBe(true);
        expect(long.title.length).toBeGreaterThan(60);
        for (const edge of [long.modelRight, long.costRight, long.replyRight])
          expect(edge, 'model, price and Reply stay in the panel').toBeLessThanOrEqual(long.panelRight + 0.5);
        expect(long.chipVisible, 'the PR chip is drawn whole').toBe(true);
        await shoot(tab, `390-${scheme}-crowded.png`, VIEWPORTS[1]);
      } finally {
        await context.close();
      }
    });
});
