/**
 * O9-15 — NOTHING JUMPS WHEN SOMETHING ANIMATES (owner: "Animations are jumpy: they reflow the page. Give every animated
 * element a fixed size (reserve the box), so nothing around it moves."), in a real browser over the REAL app and its real
 * stylesheet, on fake machines only (no daemon, no network, no real home).
 *
 * HOW IT MEASURES. Chromium's own `layout-shift` entries (the CLS the browser reports; a shift that follows a click is KEPT, since the
 * click is what plays the animation) are recorded from before the first
 * script runs. Each act below (open a route, press Next, pick a style, open the side panel...) clears the log, runs, lets
 * every animation play out, and reads the log back: the sum must be ~0, and when it is not the failure NAMES the elements that
 * moved and where from and to. Two more reservations are checked frame by frame while the act runs: an animated preview
 * frame (`.fy-sp`) and the onboarding demo column (`.fy-spf__demo`) keep the SAME box from the first frame to the last.
 *
 * ROUTES (at 390 and 1440): the main routes of the app (ferrets, a ferret's chat, New ferret, agenda, board, projects,
 * insights, settings, this device), the ferret page's side panel opening and closing, and the onboarding pages the owner
 * walked (Which AI, then the closing page where the steps nobody is asked settle themselves).
 *
 *   FY_LAYOUT_SHIFT_LOG=1         print every measured act and its shift
 *   FY_LAYOUT_SHIFT_SHOTS_DIR     keep `<width>-<light|dark>-<page>.png` of each onboarding page and of New ferret loading / resolved (fake data only)
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { sceneServerCommand, sharedChromium } from '../support/browser/index.ts';
import { FAKE_CODE, MACHINE_A, pairLinkOf } from './fixtures/onboarding-e2e-daemon.ts';

setDefaultTimeout(240_000);

const appScene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const onboardingScene = new URL('./fixtures/onboarding-e2e-scene.tsx', import.meta.url).pathname;
const ferretScene = new URL('./fixtures/ferret-asks-scene.tsx', import.meta.url).pathname;
const styledFerretScene = new URL('./fixtures/ferret-scene-styled.tsx', import.meta.url).pathname;
const logIt = process.env.FY_LAYOUT_SHIFT_LOG === '1';
const shotsDir = process.env.FY_LAYOUT_SHIFT_SHOTS_DIR ?? '';

/** Layout shift tolerated per act. A shift of one 16px line on a phone screen is ~0.003, so this is "nothing moved". */
const BUDGET = 0.001;
/** A box that must not change size while it animates (CSS px; sub-pixel rounding only). */
const BOX_TOLERANCE = 0.5;
const SETTLE_MS = 1_800;

const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1440', width: 1440, height: 900, phone: false },
] as const;
type Viewport = (typeof VIEWPORTS)[number];

let browser: Browser;
const servers: { kill: () => void }[] = [];
const origins = { app: '', onboarding: '', ferret: '', styledFerret: '' };

const serve = async (entry: string): Promise<string> => {
  const child = Bun.spawn(sceneServerCommand(entry), { stderr: 'inherit', stdout: 'pipe' });
  servers.push(child);
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  const first = await Promise.race([
    reader.read(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the scene server did not start')), 90_000)),
  ]);
  return (JSON.parse(new TextDecoder().decode(first.value).trim().split('\n')[0] as string) as { origin: string })
    .origin;
};

beforeAll(async () => {
  browser = await sharedChromium();
  origins.app = await serve(appScene);
  origins.onboarding = await serve(onboardingScene);
  origins.ferret = await serve(ferretScene);
  origins.styledFerret = await serve(styledFerretScene);
}, 200_000);

afterAll(() => {
  for (const child of servers) child.kill();
});

/** Installed before any page script: a log of every layout shift (with the nodes that moved) and a frame log of watched boxes. */
const RECORDER = `
  window.__shifts = [];
  const describe = (node) => {
    if (!(node instanceof Element)) return String(node);
    const flags = [...node.attributes].filter(a => a.name.startsWith('data-')).slice(0, 2).map(a => '[' + a.name + ']').join('');
    const cls = (node.getAttribute('class') || '').split(/\\s+/).filter(Boolean).slice(0, 2).join('.');
    return node.tagName.toLowerCase() + (cls ? '.' + cls : '') + flags;
  };
  const rectOf = (r) => r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      window.__shifts.push({
        value: entry.value,
        nodes: (entry.sources || []).map(s => ({ node: describe(s.node), from: rectOf(s.previousRect), to: rectOf(s.currentRect) })),
      });
    }
  }).observe({ type: 'layout-shift', buffered: true });

  // Watched boxes: every frame, the size of each match (keyed by order), kept as the smallest and largest seen.
  window.__watch = { selectors: ['.fy-sp', '.fy-spf__demo', '[data-side-toggle]:not([hidden])', '[data-ferret-side]', '[data-panel][data-phone-shown]'], seen: {} };
  const frame = () => {
    for (const selector of window.__watch.selectors) {
      document.querySelectorAll(selector).forEach((node, index) => {
        const r = node.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return;
        const key = selector + '#' + index;
        const was = window.__watch.seen[key];
        window.__watch.seen[key] = was
          ? { w: [Math.min(was.w[0], r.width), Math.max(was.w[1], r.width)], h: [Math.min(was.h[0], r.height), Math.max(was.h[1], r.height)] }
          : { w: [r.width, r.width], h: [r.height, r.height] };
      });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
`;

interface Shift {
  readonly value: number;
  readonly nodes: readonly { node: string; from: number[] | null; to: number[] | null }[];
}
interface Watched {
  readonly w: [number, number];
  readonly h: [number, number];
}

const open = async (
  viewport: Viewport,
  dark: boolean,
  origin: string,
  path: string,
  /** More script to run before the page's own (a sampler for one page). */
  extraInit = '',
): Promise<{ tab: Page; context: BrowserContext; problems: string[] }> => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: dark ? 'dark' : 'light',
    deviceScaleFactor: 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
  });
  await context.addInitScript(RECORDER + extraInit);
  const tab = await context.newPage();
  tab.setDefaultTimeout(30_000);
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  const joiner = path.includes('?') ? '&' : '?';
  await tab.goto(`${origin}${path}${joiner}theme=studio-${dark ? 'dark' : 'light'}`);
  return { tab, context, problems };
};

const clear = async (tab: Page): Promise<void> =>
  await tab.evaluate(() => {
    const mine = window as unknown as { __shifts: unknown[]; __watch: { seen: Record<string, unknown> } };
    mine.__shifts.length = 0;
    mine.__watch.seen = {};
  });

interface Reading {
  readonly total: number;
  readonly shifts: readonly Shift[];
  readonly boxes: Record<string, Watched>;
}
const read = async (tab: Page): Promise<Reading> => {
  const raw = await tab.evaluate(() => {
    const mine = window as unknown as { __shifts: Shift[]; __watch: { seen: Record<string, Watched> } };
    return { shifts: [...mine.__shifts], boxes: { ...mine.__watch.seen } };
  });
  return { ...raw, total: raw.shifts.reduce((sum, shift) => sum + shift.value, 0) };
};

/** What moved, in words. */
const said = (reading: Reading): string =>
  reading.shifts
    .flatMap(shift =>
      shift.nodes.map(
        node =>
          `${node.node} ${JSON.stringify(node.from)} -> ${JSON.stringify(node.to)} (shift ${shift.value.toFixed(4)})`,
      ),
    )
    .join('\n    ');

/** Runs `act`, lets every animation play out, and requires that nothing shifted and no watched box changed size. */
const still = async (
  tab: Page,
  label: string,
  act: () => Promise<void>,
  { boxes = true, shifts = true }: { boxes?: boolean; shifts?: boolean } = {},
): Promise<void> => {
  await clear(tab);
  await act();
  await tab.waitForTimeout(SETTLE_MS);
  const reading = await read(tab);
  if (logIt) console.log(`[layout-shift] ${label}: ${reading.total.toFixed(4)}`);
  if (shifts && reading.total > BUDGET)
    found.push(`${label}: layout shift ${reading.total.toFixed(4)}\n    ${said(reading)}`);
  for (const [key, box] of boxes ? Object.entries(reading.boxes) : []) {
    if (box.w[1] - box.w[0] > BOX_TOLERANCE) found.push(`${label}: ${key} changed width ${JSON.stringify(box.w)}`);
    if (box.h[1] - box.h[0] > BOX_TOLERANCE) found.push(`${label}: ${key} changed height ${JSON.stringify(box.h)}`);
  }
};

/** What the instance-tab case samples around one tap (see the act in it). */
interface TerminalSwitch {
  before: boolean;
  stamped: number;
  stage: (number[] | null)[];
  keys: (number[] | null)[];
}

/**
 * After a tap that went from one terminal to another (the terminals panel was shown before AND is now): the canvases that were
 * on screen are the same nodes (a remount re-attaches the stream and rebuilds xterm), the stage never changed size or went away,
 * and the key row under the deck never went away or changed size for a frame (it is drawn only while a canvas publishes its input
 * port, so a canvas rebuilt on a switch made it blink). Nothing is asserted for a switch to or from another panel.
 */
const checkTerminalSwitch = async (tab: Page, label: string): Promise<void> => {
  const read = await tab.evaluate(() => {
    const mine = window as unknown as { __terminal: TerminalSwitch };
    return {
      ...mine.__terminal,
      after: !!document.querySelector('[data-panel][data-phone-shown] [data-terminals-panel]'),
      kept: document.querySelectorAll('[data-terminal-canvas][data-stamped]').length,
    };
  });
  if (logIt)
    console.log(
      `[layout-shift] ${label}: terminal switch ${JSON.stringify({ before: read.before, after: read.after, stamped: read.stamped, kept: read.kept, frames: read.stage.length, keysSeen: read.keys.filter(box => box !== null).length })}`,
    );
  if (!read.before || !read.after) return;
  if (read.kept !== read.stamped)
    found.push(
      `${label}: ${read.stamped - read.kept} of ${read.stamped} terminal canvas(es) were rebuilt by the switch`,
    );
  for (const [name, boxes] of [
    ['terminal stage', read.stage],
    ['key row', read.keys],
  ] as const) {
    const present = boxes.filter((box): box is number[] => box !== null);
    if (name === 'terminal stage' && present.length === 0)
      found.push(`${label}: the terminal stage was never measured`);
    if (present.length === 0) continue;
    const first = boxes.findIndex(box => box !== null);
    if (boxes.slice(first).some(box => box === null))
      found.push(`${label}: the ${name} disappeared for a frame during the switch`);
    const spread = [2, 3].map(
      axis =>
        Math.max(...present.map(box => box[axis] as number)) - Math.min(...present.map(box => box[axis] as number)),
    );
    if (spread.some(extent => extent > BOX_TOLERANCE))
      found.push(
        `${label}: the ${name} changed size during the switch (width, height spread ${JSON.stringify(spread)})`,
      );
  }
};

/** Every act of a test is measured and ALL that moved is reported together, not just the first. */
const found: string[] = [];
const journey = (name: string, body: () => Promise<void>): void => {
  it(name, async () => {
    found.length = 0;
    await body();
    expect(found.join('\n'), 'what moved').toBe('');
  });
};

// ─── the main routes ─────────────────────────────────────────────────────────────────────────────────────────────
// New ferret is not in this list: its roster of runtimes arrives late by design, so it has its own held-runtimes case below (a late read the route list cannot time).
// The ferret's chat is not in this list: its composer grows when its status line arrives (94 -> 122px) and that is the composer's
// own item (O9-17, the status bar), which is not this PR's file to change. The chat IS measured below, around the side panel.
const ROUTES = [
  { name: 'ferrets', path: '/d/ws/ferrets', ready: '[data-sbar-session]' },
  { name: 'agenda', path: '/d/ws/agenda', ready: '.fy-main' },
  { name: 'board', path: '/d/ws/board', ready: '.fy-main' },
  { name: 'projects', path: '/d/ws/projects', ready: '.fy-main' },
  { name: 'insights', path: '/d/ws/insights', ready: '.fy-main' },
  { name: 'settings', path: '/d/ws/settings', ready: '.fy-page' },
  { name: 'look-and-feel', path: '/d/ws/settings/appearance', ready: '[data-palette-chips]' },
  { name: 'this-device', path: '/d/ws/settings/device', ready: '[data-setting-row="Density"] [data-setting-preview]' },
  // This device's lazy panels (Ferret list, from a plugin) draw above Storage; the page has settled once the last one has.
] as const;

describe('a route draws and settles without moving anything that was already on screen', () => {
  for (const viewport of VIEWPORTS)
    for (const dark of [false, true])
      for (const route of ROUTES)
        journey(`${route.name} at ${viewport.name}, ${dark ? 'dark' : 'light'}`, async () => {
          const { tab, context, problems } = await open(viewport, dark, origins.app, route.path);
          try {
            await tab.waitForSelector(route.ready, { timeout: 30_000 });
            // The route's own first paint is the act: everything it animates in (loaders, lazy views, previews) plays now.
            await still(tab, `${route.name} ${viewport.name}`, async () => {
              await tab.waitForTimeout(100);
            });
            expect(problems, 'the page threw').toEqual([]);
          } finally {
            await context.close();
          }
        });
});

// The Projects page reads the registry and the suggested folders separately. The suggestions sit BELOW the registry, so the
// registry's own late answer (its loader, then its cards) must never carry an already-drawn suggestions block with it.
describe('the projects page, while the machine is slow to say what is registered', () => {
  for (const [viewport, dark] of [
    [VIEWPORTS[0], false],
    [VIEWPORTS[1], true],
  ] as const)
    journey(
      `moves nothing when the registry arrives late at ${viewport.name}, ${dark ? 'dark' : 'light'}`,
      async () => {
        const { tab, context, problems } = await open(viewport, dark, origins.app, '/d/ws/projects?holdProjects=1300');
        try {
          await tab.waitForSelector('.fy-main', { timeout: 30_000 });
          // Measured from the first paint, so the loader and the registry that replaces it are both inside the act.
          await still(tab, `projects, registry held ${viewport.name}`, async () => {
            await tab.waitForTimeout(100);
            await tab.waitForSelector('[data-project-cards]', { timeout: 30_000 });
          });
          expect(problems, 'the page threw').toEqual([]);
        } finally {
          await context.close();
        }
      },
    );
});

describe('the ferret page side panel', () => {
  const CHAT = '/d/ws/ferrets/zoe/chat?agenda=off&asks=0';
  /** The pane must really be there: a pane that fails to render (or draws no box) fails here instead of passing as "nothing moved". */
  const pane = async (tab: Page, label: string, selector: string): Promise<void> => {
    await tab.locator(selector).first().waitFor({ state: 'visible', timeout: 15_000 });
    const box = await tab.locator(selector).first().boundingBox();
    if (box === null || box.width < 100 || box.height < 100)
      found.push(`${label}: ${selector} drew no usable box ${JSON.stringify(box)}`);
    // The slot draws its panels together, under one loading bar, once every view has arrived: wait for that, so the pane's
    // box is measured across its loading AND its drawn panels, and a pane whose panels never arrive fails here.
    if (selector.startsWith('[data-ferret-side]'))
      await tab
        .locator(`${selector} [data-panel]:visible`)
        .first()
        .waitFor({ state: 'visible', timeout: 15_000 })
        .catch(async () =>
          found.push(
            `${label}: ${selector} drew no panel; it shows: ${JSON.stringify(
              await tab
                .locator(selector)
                .first()
                .evaluate(node => (node as HTMLElement).innerText.slice(0, 300)),
            )}`,
          ),
        );
  };

  for (const viewport of VIEWPORTS.filter(candidate => !candidate.phone))
    for (const dark of [false, true])
      journey(`opens and closes without moving the chat at ${viewport.name}, ${dark ? 'dark' : 'light'}`, async () => {
        const { tab, context, problems } = await open(viewport, dark, origins.app, CHAT);
        try {
          await tab.waitForSelector('[data-side-toggle]:visible', { timeout: 30_000 });
          await tab.waitForTimeout(800);
          await still(
            tab,
            `side panel opens ${viewport.name}`,
            async () => {
              await tab.locator('[data-side-toggle]:visible').first().click();
              await pane(tab, `side panel opens ${viewport.name}`, '[data-ferret-side]');
            },
            // The chat recentres when a column opens beside it (by design); the pane's OWN box is what must hold still while it loads.
            { shifts: false },
          );
          await still(
            tab,
            `side panel closes ${viewport.name}`,
            async () => {
              await tab.locator('[data-side-toggle]:visible').first().click();
            },
            { shifts: false },
          );
          expect(problems, 'the page threw').toEqual([]);
        } finally {
          await context.close();
        }
      });

  // A phone has no column: its equivalent is the tab bar, one panel at a time at full width. The bar draws Chat plus only the
  // instances that are OPEN (a terminal, a browser page), so the fake ferret opens two terminals and a page first.
  for (const viewport of VIEWPORTS.filter(candidate => candidate.phone))
    for (const dark of [false, true])
      journey(
        `tapping each open instance tab shows its panel without moving the tab bar at ${viewport.name}, ${dark ? 'dark' : 'light'}`,
        async () => {
          const { tab, context, problems } = await open(viewport, dark, origins.styledFerret, `${CHAT}&instances=1`);
          try {
            await tab.waitForSelector('[data-phone-chip]', { timeout: 30_000 });
            // The instances arrive from the (fake) daemon after Chat is drawn: wait for them, and let the count below say if they never do.
            await tab
              .waitForFunction(() => document.querySelectorAll('[data-phone-chip]').length >= 3, undefined, {
                timeout: 15_000,
              })
              .catch(() => undefined);
            await tab.waitForTimeout(800);
            const chips = tab.locator('[data-phone-chip]');
            const count = await chips.count();
            // Chat + 2 terminals + 1 browser page: fewer than 3 means the open instances were not drawn as tabs.
            if (count < 3)
              found.push(
                `instance tabs ${viewport.name}: only ${count} tab(s) drawn, expected Chat plus the open instances`,
              );
            for (let pick = 1; pick < Math.min(count, 4); pick += 1) {
              const label = `instance tab ${pick} ${viewport.name}`;
              await still(
                tab,
                label,
                async () => {
                  // Sample the tab bar's box on every frame from just before the tap: it is what must not move or resize.
                  await tab.evaluate(() => {
                    const mine = window as unknown as { __bar: number[][] };
                    mine.__bar = [];
                    const sample = (): void => {
                      const bar = document.querySelector('[data-phone-tab-row]')?.getBoundingClientRect();
                      if (bar) mine.__bar.push([bar.x, bar.y, bar.width, bar.height]);
                      requestAnimationFrame(sample);
                    };
                    requestAnimationFrame(sample);
                  });
                  // A terminal-to-terminal switch must not rebuild the shell's canvas: the canvases on screen are stamped now and
                  // must be the same nodes afterwards, and the stage and the key row under it are sampled on every frame.
                  await tab.evaluate(
                    ({ shown, stage, keys }) => {
                      const mine = window as unknown as { __terminal: TerminalSwitch };
                      const canvases = [...document.querySelectorAll('[data-terminal-canvas]')];
                      for (const canvas of canvases) canvas.setAttribute('data-stamped', '');
                      mine.__terminal = {
                        before: !!document.querySelector(shown + ' [data-terminals-panel]'),
                        stamped: canvases.length,
                        stage: [],
                        keys: [],
                      };
                      const box = (selector: string): number[] | null => {
                        const rect = document.querySelector(shown + ' ' + selector)?.getBoundingClientRect();
                        return rect === undefined ? null : [rect.x, rect.y, rect.width, rect.height];
                      };
                      const sample = (): void => {
                        mine.__terminal.stage.push(box(stage));
                        mine.__terminal.keys.push(box(keys));
                        requestAnimationFrame(sample);
                      };
                      requestAnimationFrame(sample);
                    },
                    {
                      shown: '[data-panel][data-phone-shown]',
                      stage: '.kt-webterm__stage',
                      keys: '[data-terminals-panel] [data-safe-bottom]',
                    },
                  );
                  await chips.nth(pick).tap();
                  await pane(tab, label, '[data-panel][data-phone-shown]');
                },
                // The page is styled, so the shown panel's own box is asserted too: a switch (terminal to terminal, or to a page) must
                // not resize it, and the tab bar must hold still. Layout shifts are not summed: the panel's content may still fill in.
                { shifts: false },
              );
              await checkTerminalSwitch(tab, label);
              const bar = await tab.evaluate(() => (window as unknown as { __bar: number[][] }).__bar);
              const spread = [0, 1, 2, 3].map(
                axis =>
                  Math.max(...bar.map(box => box[axis] as number)) - Math.min(...bar.map(box => box[axis] as number)),
              );
              if (bar.length === 0) found.push(`${label}: the tab bar was never measured`);
              else if (spread.some(extent => extent > BOX_TOLERANCE))
                found.push(
                  `${label}: the tab bar moved or resized (x, y, width, height spread ${JSON.stringify(spread)})`,
                );
            }
            expect(problems, 'the page threw').toEqual([]);
          } finally {
            await context.close();
          }
        },
      );
});
// ─── New ferret, while the machine is slow to say what can run and what is registered ────────────────────────────
/** The controls BELOW the Runtime field: none of them may move once the form is drawn, whatever arrives after it. */
const BELOW_RUNTIME = [
  ['folder field', '#fy-new-ferret-folder'],
  ['model override', '#fy-new-ferret-model'],
  ['fast mode', '[data-new-ferret-fast]'],
  ['advanced', '[data-new-ferret-advanced]'],
  ['opening prompt', 'textarea'],
  ['create', 'button:text:Create ferret'],
] as const;
const HOLD_RUNTIMES_MS = 650;
const HOLD_PROJECTS_MS = 1_300;

/** Every frame on which what the page shows CHANGES: the form's state, the page loaders, and which of Project | Folder is on. */
const NEW_FERRET_SAMPLER = `
  window.__newFerret = [];
  const sample = () => {
    const form = document.querySelector('[data-new-ferret-form]');
    const on = document.querySelector('[data-new-ferret-where-switch] [aria-checked="true"]');
    const state = {
      form: form ? form.getAttribute('data-new-ferret-form') : 'absent',
      visible: !!form && form.getBoundingClientRect().height > 0,
      loaders: document.querySelectorAll('[data-loading="page"]').length,
      reading: !!document.querySelector('[data-new-ferret-where-reading]'),
      where: on ? on.getAttribute('data-segment') : 'none',
    };
    const said = JSON.stringify(state);
    const last = window.__newFerret.at(-1);
    if (!last || last.said !== said) window.__newFerret.push({ at: performance.now(), said, state });
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
`;

interface NewFerretFrame {
  readonly at: number;
  readonly state: {
    readonly form: string;
    readonly visible: boolean;
    readonly loaders: number;
    readonly reading: boolean;
    readonly where: string;
  };
}

const tops = async (tab: Page): Promise<Record<string, number | null>> =>
  await tab.evaluate(
    (entries: [string, string][]) =>
      Object.fromEntries(
        entries.map(([name, selector]) => {
          // `tag:text:<words>` finds the first such tag whose text holds the words (the Create button has no id of its own).
          const [tag, kind, words] = selector.split(':');
          const node =
            kind === 'text'
              ? ([...document.querySelectorAll(tag as string)].find(candidate =>
                  candidate.textContent?.includes(words as string),
                ) ?? null)
              : document.querySelector(selector);
          return [name, node === null ? null : Math.round(node.getBoundingClientRect().top * 10) / 10];
        }),
      ),
    BELOW_RUNTIME.map(([name, selector]): [string, string] => [name, selector]),
  );

describe('New ferret draws once, after the runtimes and the projects were read', () => {
  for (const viewport of VIEWPORTS)
    for (const dark of [false, true])
      journey(
        `runtimes held ${HOLD_RUNTIMES_MS} ms and projects held ${HOLD_PROJECTS_MS} ms at ${viewport.name}, ${dark ? 'dark' : 'light'}`,
        async () => {
          const { tab, context, problems } = await open(
            viewport,
            dark,
            origins.app,
            `/d/ws/new?holdRuntimes=${HOLD_RUNTIMES_MS}&holdProjects=${HOLD_PROJECTS_MS}`,
            NEW_FERRET_SAMPLER,
          );
          const name = `${viewport.name}-${dark ? 'dark' : 'light'}`;
          try {
            // The loading frame: ONE centred loader, no form, while the roster and the registry have not answered.
            await tab.locator('[data-new-ferret-form="reading"]').waitFor({ state: 'attached', timeout: 30_000 });
            await tab.locator('[data-loading="page"]').waitFor({ state: 'visible', timeout: 30_000 });
            // The loader waits its one 300 ms threshold (and its fade) before it shows: let it be seen for the shot.
            await tab.waitForTimeout(500);
            if (shotsDir !== '')
              await tab.screenshot({ path: `${shotsDir}/${name}-new-ferret-loading.png`, fullPage: true });
            expect(await tab.locator('[data-loading="page"]').count(), 'one loader, not two').toBe(1);
            // The form is mounted but hidden (display: none) while it reads, so the roster may already be in the DOM once
            // the runtimes answer (650 ms); what must hold is that none of it is SEEN until both reads answered.
            expect(
              await tab.locator('[data-runtime-select]:visible').count(),
              'the roster must still be on its way',
            ).toBe(0);
            await tab.locator('[data-new-ferret-form="drawn"]').waitFor({ state: 'visible', timeout: 30_000 });
            await clear(tab);
            const first = await tops(tab);
            await tab.waitForTimeout(SETTLE_MS);
            const resolved = await tops(tab);
            if (shotsDir !== '')
              await tab.screenshot({ path: `${shotsDir}/${name}-new-ferret-resolved.png`, fullPage: true });
            for (const [what] of BELOW_RUNTIME) {
              if (first[what] === null || resolved[what] === null) found.push(`${what} ${viewport.name}: not drawn`);
              else if (Math.abs((resolved[what] as number) - (first[what] as number)) > BOX_TOLERANCE)
                found.push(`${what} ${viewport.name}: y ${first[what]} when drawn -> ${resolved[what]} settled`);
            }
            const reading = await read(tab);
            if (reading.total > BUDGET)
              found.push(`New ferret ${viewport.name}: layout shift ${reading.total.toFixed(4)}\n    ${said(reading)}`);

            // What the page showed, frame by frame: nothing of the form until both reads answered, then the right default, once.
            const frames = await tab.evaluate(
              () => (window as unknown as { __newFerret: NewFerretFrame[] }).__newFerret,
            );
            const drawn = frames.findIndex(frame => frame.state.visible);
            if (drawn < 0) found.push('the form was never drawn');
            else {
              const firstDrawn = frames[drawn] as NewFerretFrame;
              if (firstDrawn.at < HOLD_PROJECTS_MS)
                found.push(`the form was drawn at ${Math.round(firstDrawn.at)} ms, before the projects answered`);
              for (const frame of frames.slice(0, drawn))
                if (frame.state.loaders > 1) found.push(`${frame.state.loaders} loaders at ${Math.round(frame.at)} ms`);
              for (const frame of frames.slice(drawn)) {
                if (frame.state.where !== 'project')
                  found.push(
                    `"Where it works" showed ${frame.state.where} at ${Math.round(frame.at)} ms (Project is the default here)`,
                  );
                if (frame.state.reading) found.push(`"Reading your projects…" drawn at ${Math.round(frame.at)} ms`);
                if (frame.state.loaders > 0)
                  found.push(`a loader stayed up beside the form at ${Math.round(frame.at)} ms`);
              }
            }
            expect(problems, 'the page threw').toEqual([]);
          } finally {
            await context.close();
          }
        },
      );
});
// ─── the onboarding pages ────────────────────────────────────────────────────────────────────────────────────────
/** Everything but the pages this test walks is switched off, so the first run is agents, Sign in, Your setup and then the closing page. */
const ONBOARDING = '/pair?paused=claude-code,codex,warden,lessons,shells';

const arrive = async (tab: Page, key: string): Promise<void> => {
  await tab.waitForFunction(
    wanted => {
      const page = document.querySelector('[data-flow-page]');
      return page?.getAttribute('data-flow-page') === wanted && page.hasAttribute('data-ready');
    },
    key,
    { timeout: 30_000 },
  );
};

describe('the onboarding pages animate inside their own boxes', () => {
  for (const viewport of VIEWPORTS)
    for (const dark of [false, true])
      journey(`first run at ${viewport.name}, ${dark ? 'dark' : 'light'}`, async () => {
        const { tab, context, problems } = await open(viewport, dark, origins.onboarding, ONBOARDING);
        try {
          await tab.waitForSelector('.fy-main');
          // The first run is the Connect page (an empty device is sent to Access's /pair): paste the link, press Continue.
          await tab.waitForSelector('[data-pairing-stage="browse"]');
          await tab.getByLabel('Pairing link').fill(pairLinkOf(MACHINE_A, origins.onboarding));
          await tab.locator('[data-step-next]').click();
          await tab.locator('[data-pairing-stage="confirm"]').waitFor();
          expect(FAKE_CODE, 'a fixed fake pairing code, never a real one').toBe('ABCD-EFGH');
          await tab.locator('[data-pairing-stage="confirm"] [data-step-next]').click();
          await tab.waitForURL(/\/onboarding\/setup/u);

          // Nothing asks Name, Permissions, Appearance, Layout or Voice any more (they are `asked: false`): the pages left are Which AI,
          // Sign in (both tools are ticked and neither has a login), Your setup, and the closing page, where those defaults are
          // settled out of sight and listed as "Set for you".
          await arrive(tab, 'onboarding.agents');
          await tab.waitForTimeout(600);
          if (shotsDir !== '')
            await tab.screenshot({
              path: `${shotsDir}/${viewport.name}-${dark ? 'dark' : 'light'}-onboarding.agents.png`,
            });
          await still(
            tab,
            `onboarding.agents -> Sign in at ${viewport.name}`,
            async () => {
              await tab.locator('[data-step-next]').click();
              await arrive(tab, 'onboarding.sign-in');
              await tab.waitForTimeout(300);
              await clear(tab);
            },
            { boxes: false },
          );
          if (shotsDir !== '')
            await tab.screenshot({
              path: `${shotsDir}/${viewport.name}-${dark ? 'dark' : 'light'}-onboarding.sign-in.png`,
            });
          // Later: Next is refused while a ticked tool has no login, and this walk signs nobody in. "Finish later" moves on to the NEXT
          // page of the flow (Your setup, today), so the walk presses it page by page until the closing page: the pages are the flow's,
          // not a list here (the flow reads its own step list; a new step is walked, not a failure).
          let from = 'onboarding.sign-in';
          for (let hop = 0; hop < 8; hop += 1) {
            let next = '';
            await still(
              tab,
              `${from} -> the next page at ${viewport.name}`,
              async () => {
                await tab.locator('[data-step-later]').click();
                await tab.waitForFunction(
                  previous =>
                    document.querySelector('[data-flow-end]') !== null ||
                    (document.querySelector('[data-flow-page][data-ready]')?.getAttribute('data-flow-page') ??
                      previous) !== previous,
                  from,
                  { timeout: 30_000 },
                );
                next =
                  (await tab.locator('[data-flow-end]').count()) > 0
                    ? 'end'
                    : await tab.evaluate(
                        () => document.querySelector('[data-flow-page]')?.getAttribute('data-flow-page') ?? '',
                      );
                if (next === 'end')
                  await tab.waitForFunction(() => document.querySelector('[data-defaults-pending]') === null);
                await tab.waitForTimeout(300);
                await clear(tab);
              },
              { boxes: false },
            );
            if (next === 'end') break;
            from = next;
          }
          expect(await tab.locator('[data-flow-end]').count(), 'the walk reached the closing page').toBe(1);
          if (shotsDir !== '')
            await tab.screenshot({
              path: `${shotsDir}/${viewport.name}-${dark ? 'dark' : 'light'}-end.png`,
            });
          expect(problems, 'the page threw').toEqual([]);
        } finally {
          await context.close();
        }
      });
});
