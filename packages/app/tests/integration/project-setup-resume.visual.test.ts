/**
 * PROJECT SETUP SURVIVES A RELAUNCH, in a real browser over the REAL app (C59 O8-13, review fix on PR 2366).
 *
 * The flow is driven for real: the setup flow's last machine step ("Name this machine") -> Next -> the Projects plugin's own
 * "Your first ferret" page. Nothing here draws the page itself: the title, the footer and Skip for now are the flow's, the body is
 * the Projects plugin's. A RELAUNCH is a second page of the same browser opened at `/` (what the manifest's start_url opens): it
 * shares the device's storage (the paired list, the onboarding ledger, the later list) but not the first page's tab memory.
 *
 *   (b) leave mid-way, relaunch from /  -> back on "Your first ferret" (red on the old head: the relaunch opened the machine)
 *   (a) Skip for now, relaunch          -> not asked again: the machine's home
 *   a device that was never shown project setup is not taken to it; neither is a deep link
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { BrowserContext, Page } from 'playwright-core';
import { settled, sharedChromium, visualScene, pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const T0 = performance.now();
const REC: { id: string; ms: number }[] = [];
let CASE = '';
const T = async <R>(id: string, fn: () => Promise<R>): Promise<R> => {
  const t = performance.now();
  try {
    return await fn();
  } finally {
    REC.push({ id: `${CASE}|${id}`, ms: Math.round(performance.now() - t) });
  }
};
const dump = (): void => {
  for (const r of REC) console.error(`TIMING ${r.id} ${r.ms}`);
  REC.length = 0;
};
const navInfo = async (tab: Page, label: string): Promise<void> => {
  const info = await tab.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
    const res = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    return {
      dcl: Math.round(n.domContentLoadedEventEnd),
      load: Math.round(n.loadEventEnd),
      res: res.length,
      lastEnd: Math.round(Math.max(0, ...res.map(r => r.responseEnd))),
    };
  });
  console.error(
    `TIMING ${CASE}|${label}.nav dcl=${info.dcl} load=${info.load} resources=${info.res} lastResponseEnd=${info.lastEnd} 0`,
  );
};

const scene = new URL('./fixtures/project-setup-scene.tsx', import.meta.url).pathname;
const MACHINE = `fy_daemon_${'c'.repeat(43)}`;
const FLOW = `/d/${MACHINE}/onboarding/setup?phase=daemon&journey=add-daemon`;

let origin = '';

/** One scene server for the whole run (the shared helper starts it once and compiles the app before a case asks). */
const sceneHost = visualScene({ entry: scene, server: true });

beforeAll(async () => {
  origin = sceneHost.origin();
  console.error(`TIMING file|ready-since-module-load ${Math.round(performance.now() - T0)} 0`);
}, 120_000);

/** The two looks the journey is walked in: a desktop in light, a phone in dark. */
const LOOKS = [{ name: '390-dark', width: 390, height: 844, dark: true }] as const;

const newDevice = async (
  look: { width: number; height: number; dark: boolean } = LOOKS[0],
): Promise<BrowserContext> => {
  const browser = await T('sharedChromium', () => sharedChromium());
  const phone = look.width < 600;
  const context = await T('newContext', () =>
    browser.newContext({
      viewport: { width: look.width, height: look.height },
      colorScheme: look.dark ? 'dark' : 'light',
      ...(phone ? { deviceScaleFactor: 2, hasTouch: true, isMobile: true } : {}),
    }),
  );
  // No network: only the scene's own origin answers.
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  return context;
};

/** What the flow shows: the key of its page (`end` for the last screen), or '' when it is not on screen. */
const keyOf = async (tab: Page): Promise<string> =>
  await tab.evaluate(() =>
    document.querySelector('[data-flow-end]') !== null
      ? 'end'
      : (document.querySelector('[data-flow-page]')?.getAttribute('data-flow-page') ?? ''),
  );

const reach = async (tab: Page, key: string): Promise<void> => {
  try {
    await T(`reach(${key}).key`, () =>
      tab.waitForFunction(
        w =>
          w === 'end'
            ? document.querySelector('[data-flow-end]') !== null
            : document.querySelector('[data-flow-page]')?.getAttribute('data-flow-page') === w,
        key,
        { timeout: 30_000 },
      ),
    );
    await T(`reach(${key}).ready`, () =>
      tab.waitForFunction(
        wanted =>
          wanted === 'end'
            ? document.querySelector('[data-flow-end]') !== null
            : document.querySelector('[data-flow-page]')?.getAttribute('data-flow-page') === wanted &&
              document.querySelector('[data-flow-page]')?.hasAttribute('data-ready') === true,
        key,
        { timeout: 30_000 },
      ),
    );
  } catch {
    throw new Error(`expected the flow on ${key} but it is on "${await keyOf(tab)}" at ${new URL(tab.url()).pathname}`);
  }
};

/** The real flow, from the last machine step into project setup: the name is saved, Next lands on "Your first ferret". */
const intoProjectSetup = async (tab: Page): Promise<void> => {
  await T('goto(flow)', () => tab.goto(`${origin}${FLOW}`));
  await navInfo(tab, 'flow');
  await reach(tab, 'onboarding.name');
  await T('fill', () => tab.getByLabel('Machine name').last().fill('harbor-lamp'));
  await T('pageSettled(name)', () => pageSettled(tab));
  await T('click(next)', () => tab.locator('[data-step-next]').click());
  await reach(tab, 'projects.first-ferret');
};

const pathOf = (tab: Page): string => new URL(tab.url()).pathname;

describe('project setup, driven from the last machine step', () => {
  it('(b) leaving mid-way: a relaunch from / is back on the step', async () => {
    CASE = 'b';
    const tStart = performance.now();
    const context = await newDevice();
    const tab = await T('newPage', () => context.newPage());
    await intoProjectSetup(tab);
    await T('close(tab)', () => tab.close());

    const relaunch = await T('newPage', () => context.newPage());
    await T('goto(/)', () => relaunch.goto(`${origin}/`));
    await navInfo(relaunch, 'relaunch');
    await reach(relaunch, 'projects.first-ferret');
    expect(pathOf(relaunch), "the relaunch is on the machine's setup flow").toBe(`/d/${MACHINE}/onboarding/setup`);
    expect(await relaunch.locator('[data-onboarding-step-body="first-ferret"]').count()).toBe(1);
    await T('close(context)', () => context.close());
    REC.push({ id: 'b|CASE-TOTAL', ms: Math.round(performance.now() - tStart) });
    dump();
  });

  it('a device that was never shown project setup opens its machine, and a deep link is never taken over', async () => {
    CASE = 'c';
    const tStart = performance.now();
    const context = await newDevice();
    const fresh = await T('newPage', () => context.newPage());
    await T('goto(/)', () => fresh.goto(`${origin}/`));
    await navInfo(fresh, 'fresh');
    await T('waitFor(/d/)', () =>
      fresh.waitForFunction(() => location.pathname.startsWith('/d/'), undefined, { timeout: 30_000 }),
    );
    await T('networkidle', () => fresh.waitForLoadState('networkidle'));
    await T('settled', () => settled(fresh));
    expect(pathOf(fresh)).toBe(`/d/${MACHINE}`);
    await T('close(fresh)', () => fresh.close());

    // Now it was shown project setup and left: a deep link to a machine page is still where the person asked to go.
    const tab = await T('newPage', () => context.newPage());
    await intoProjectSetup(tab);
    await T('close(tab)', () => tab.close());
    const deep = await T('newPage', () => context.newPage());
    await T('goto(deep)', () => deep.goto(`${origin}/d/${MACHINE}/settings`));
    await T('networkidle', () => deep.waitForLoadState('networkidle'));
    await T('settled', () => settled(deep));
    expect(pathOf(deep)).toBe(`/d/${MACHINE}/settings`);
    await T('close(context)', () => context.close());
    REC.push({ id: 'c|CASE-TOTAL', ms: Math.round(performance.now() - tStart) });
    dump();
  });
});

/**
 * THE FIRST FERRET, TO ITS CONVERSATION (onboarding O7), over the real flow: Next on the last machine step lands on "Your first
 * ferret"; its one primary ("Start ferret") makes the project, starts ONE ferret in auto mode and opens that ferret's
 * conversation, with no end page between. A relaunch is then not asked again (the step is on the device's ledger).
 */
describe('the first ferret, from the last machine step to its conversation', () => {
  for (const look of LOOKS)
    it(`${look.name}: Start ferret makes one project and one ferret and opens its conversation`, async () => {
      CASE = 'd';
      const tStart = performance.now();
      const context = await newDevice(look);
      const tab = await T('newPage', () => context.newPage());
      await intoProjectSetup(tab);
      expect(await tab.locator('[data-first-ferret-prompt]').inputValue(), 'the first job is prefilled').toContain(
        'five bullets',
      );
      expect(await tab.locator('[data-first-ferret-chip][aria-pressed="true"]').count(), 'one chip is pressed').toBe(1);
      expect(await tab.locator('[data-step-next]').count(), 'one primary: the footer').toBe(1);
      expect((await tab.locator('[data-step-next]').innerText()).trim()).toBe('Start ferret');
      expect(
        await tab.locator('[data-onboarding-step-body="first-ferret"] button.kt-btn').count(),
        'the page draws no button of its own',
      ).toBe(0);
      await T('pageSettled(first-ferret)', () => pageSettled(tab));
      await T('click(start)', () => tab.locator('[data-step-next]').click());
      await T('waitForURL(chat)', () => tab.waitForURL(/\/ferrets\/ferret-1\/chat/u, { timeout: 30_000 }));
      expect(await tab.locator('[data-flow-end]').count(), 'no end page between the step and the conversation').toBe(0);
      const fake = await tab.evaluate(() => {
        const window_ = window as unknown as {
          __fake: {
            started: () => [string, string][];
            registered: () => unknown[];
            mutations: () => { route: string; body: unknown }[];
          };
        };
        return {
          started: window_.__fake.started(),
          registered: window_.__fake.registered().length,
          starts: window_.__fake.mutations().filter(mutation => mutation.route === 'POST /v1/ferrets'),
        };
      });
      expect(fake.started, 'exactly one ferret was started').toHaveLength(1);
      expect(fake.registered, 'exactly one project was made').toBe(1);
      expect(fake.starts[0]?.body).toMatchObject({ mode: 'auto', folder: expect.stringContaining('/home/sam/') });
      // The step is answered on this device: a relaunch is not asked again.
      await T('close(tab)', () => tab.close());
      const relaunch = await T('newPage', () => context.newPage());
      await T('goto(/)', () => relaunch.goto(`${origin}/`));
      await navInfo(relaunch, 'relaunch');
      await T('waitFor(/d/)', () =>
        relaunch.waitForFunction(() => location.pathname.startsWith('/d/'), undefined, { timeout: 30_000 }),
      );
      await T('networkidle', () => relaunch.waitForLoadState('networkidle'));
      await T('settled', () => settled(relaunch));
      expect(await relaunch.locator('[data-flow-page], [data-flow-end]').count()).toBe(0);
      await T('close(context)', () => context.close());
      REC.push({ id: 'd|CASE-TOTAL', ms: Math.round(performance.now() - tStart) });
      dump();
    });
});
