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
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { BrowserContext, Page } from 'playwright-core';
import { sceneServerCommand, settled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(180_000);

const scene = new URL('./fixtures/project-setup-scene.tsx', import.meta.url).pathname;
const MACHINE = `fy_daemon_${'c'.repeat(43)}`;
const FLOW = `/d/${MACHINE}/onboarding/setup?phase=daemon&journey=add-daemon`;

let server: ReturnType<typeof Bun.spawn> | undefined;
let origin = '';

beforeAll(async () => {
  server = Bun.spawn(sceneServerCommand(scene), { stderr: 'inherit', stdout: 'pipe' });
  const reader = (server.stdout as ReadableStream<Uint8Array>).getReader();
  const first = await Promise.race([
    reader.read(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the scene server did not start')), 90_000)),
  ]);
  origin = (JSON.parse(new TextDecoder().decode(first.value).trim().split('\n')[0] as string) as { origin: string })
    .origin;
}, 120_000);

afterAll(() => {
  server?.kill();
});

/** The two looks the journey is walked in: a desktop in light, a phone in dark. */
const LOOKS = [
  { name: '1280-light', width: 1_280, height: 800, dark: false },
  { name: '390-dark', width: 390, height: 844, dark: true },
] as const;

const newDevice = async (
  look: { width: number; height: number; dark: boolean } = LOOKS[0],
): Promise<BrowserContext> => {
  const browser = await sharedChromium();
  const phone = look.width < 600;
  const context = await browser.newContext({
    viewport: { width: look.width, height: look.height },
    colorScheme: look.dark ? 'dark' : 'light',
    ...(phone ? { deviceScaleFactor: 2, hasTouch: true, isMobile: true } : {}),
  });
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
    await tab.waitForFunction(
      wanted =>
        wanted === 'end'
          ? document.querySelector('[data-flow-end]') !== null
          : document.querySelector('[data-flow-page]')?.getAttribute('data-flow-page') === wanted &&
            document.querySelector('[data-flow-page]')?.hasAttribute('data-ready') === true,
      key,
      { timeout: 30_000 },
    );
  } catch {
    throw new Error(`expected the flow on ${key} but it is on "${await keyOf(tab)}" at ${new URL(tab.url()).pathname}`);
  }
};

/** The real flow, from the last machine step into project setup: the name is saved, Next lands on "Your first ferret". */
const intoProjectSetup = async (tab: Page): Promise<void> => {
  await tab.goto(`${origin}${FLOW}`);
  await reach(tab, 'onboarding.name');
  await tab.getByLabel('Machine name').last().fill('harbor-lamp');
  await tab.locator('[data-step-next]').click();
  await reach(tab, 'projects.first-ferret');
};

const pathOf = (tab: Page): string => new URL(tab.url()).pathname;

describe('project setup, driven from the last machine step', () => {
  it('lands on "Your first ferret" with the flow\'s own footer and Skip for now', async () => {
    const context = await newDevice();
    const tab = await context.newPage();
    await intoProjectSetup(tab);
    expect(await tab.locator('[data-flow-page="projects.first-ferret"]').count()).toBe(1);
    expect(
      await tab.locator('[data-onboarding-step-body="first-ferret"]').count(),
      'the Projects plugin draws the body',
    ).toBe(1);
    expect((await tab.locator('[data-flow-later]').innerText()).trim()).toBe('Skip for now');
    expect(await tab.locator('[data-step-next]').count()).toBe(1);
    await context.close();
  });

  it('(b) leaving mid-way: a relaunch from / is back on the step', async () => {
    const context = await newDevice();
    const tab = await context.newPage();
    await intoProjectSetup(tab);
    // The person leaves without an answer: the tab is closed; the device keeps its storage.
    await tab.close();

    const relaunch = await context.newPage();
    await relaunch.goto(`${origin}/`);
    await reach(relaunch, 'projects.first-ferret');
    expect(pathOf(relaunch), "the relaunch is on the machine's setup flow").toBe(`/d/${MACHINE}/onboarding/setup`);
    expect(await relaunch.locator('[data-onboarding-step-body="first-ferret"]').count()).toBe(1);
    await context.close();
  });

  it('(a) Skip for now: a relaunch is not asked again', async () => {
    const context = await newDevice();
    const tab = await context.newPage();
    await intoProjectSetup(tab);
    await tab.locator('[data-flow-later]').click();
    await reach(tab, 'end');
    expect(
      await tab.evaluate(() => (window as unknown as { __fake: { later: () => string | null } }).__fake.later()),
      "the skip is on the device's later list",
    ).toContain('projects.first-ferret');
    await tab.close();

    const relaunch = await context.newPage();
    await relaunch.goto(`${origin}/`);
    await relaunch.waitForFunction(() => location.pathname.startsWith('/d/'), undefined, { timeout: 30_000 });
    // A wrong redirect would follow an answer the app is still waiting for: read where the relaunch is once every request has answered and the page has settled (no fixed wait).
    await relaunch.waitForLoadState('networkidle');
    await settled(relaunch);
    expect(pathOf(relaunch), 'the relaunch opens the machine, not the setup flow').toBe(`/d/${MACHINE}`);
    expect(await relaunch.locator('[data-flow-page], [data-flow-end]').count()).toBe(0);
    await context.close();
  });

  it('a device that was never shown project setup opens its machine, and a deep link is never taken over', async () => {
    const context = await newDevice();
    const fresh = await context.newPage();
    await fresh.goto(`${origin}/`);
    await fresh.waitForFunction(() => location.pathname.startsWith('/d/'), undefined, { timeout: 30_000 });
    await fresh.waitForLoadState('networkidle');
    await settled(fresh);
    expect(pathOf(fresh)).toBe(`/d/${MACHINE}`);
    await fresh.close();

    // Now it was shown project setup and left: a deep link to a machine page is still where the person asked to go.
    const tab = await context.newPage();
    await intoProjectSetup(tab);
    await tab.close();
    const deep = await context.newPage();
    await deep.goto(`${origin}/d/${MACHINE}/settings`);
    await deep.waitForLoadState('networkidle');
    await settled(deep);
    expect(pathOf(deep)).toBe(`/d/${MACHINE}/settings`);
    await context.close();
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
      const context = await newDevice(look);
      const tab = await context.newPage();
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
      await tab.locator('[data-step-next]').click();
      await tab.waitForURL(/\/ferrets\/ferret-1\/chat/u, { timeout: 30_000 });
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
      await tab.close();
      const relaunch = await context.newPage();
      await relaunch.goto(`${origin}/`);
      await relaunch.waitForFunction(() => location.pathname.startsWith('/d/'), undefined, { timeout: 30_000 });
      await relaunch.waitForLoadState('networkidle');
      await settled(relaunch);
      expect(await relaunch.locator('[data-flow-page], [data-flow-end]').count()).toBe(0);
      await context.close();
    });
});
