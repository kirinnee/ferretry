/**
 * PROJECT SETUP SURVIVES A RELAUNCH, in a real browser over the REAL app (C59 O8-13, review fix on PR 2366).
 *
 * The flow is driven for real: the setup flow's last machine step ("Name this machine") -> Next -> the Projects plugin's own
 * "Your first ferret" page. Nothing here draws the page itself: the title, the footer and Skip for now are the flow's, the body is
 * the Projects plugin's. A RELAUNCH is a second page of the same browser opened at `/` (what the manifest's start_url opens): it
 * shares the device's storage (the paired list, the onboarding ledger, the later list) but not the first page's tab memory.
 *
 * ONE DEVICE, ONE JOURNEY, four page loads (each load of the real app is ~2.5 s, so the cases are walked in order on one device
 * instead of three devices that each walk the same steps again). The three tests below depend on each other IN ORDER: a test that
 * finds the device its predecessor should have left missing says so, instead of failing somewhere unrelated. The cases they carry:
 *
 *   (c) a device that was never shown project setup opens its machine             test 1, the first load
 *   (d) the page "Your first ferret" is the real one, one primary, no own button  test 1, the walk
 *   (b) leave mid-way, relaunch from /  -> back on "Your first ferret"            test 2 (red on the old head: the relaunch opened the machine)
 *   (c) ... and a deep link is never taken over                                   test 2, a page beside the relaunch
 *   (d) Start ferret: one project, one ferret, its conversation                   test 3
 *   (d) answered, a relaunch is not asked again                                   test 3, the last load
 *
 * Two paths differ from the three separate walks: the flow is entered INSIDE the app (a history entry, no new page load) after the
 * first load, and Start ferret is pressed on the RELAUNCHED page, not directly after the walk.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { BrowserContext, Page } from 'playwright-core';
import { settled, sharedChromium, visualScene, pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(180_000);

const scene = new URL('./fixtures/project-setup-scene.tsx', import.meta.url).pathname;
const MACHINE = `fy_daemon_${'c'.repeat(43)}`;
const FLOW = `/d/${MACHINE}/onboarding/setup?phase=daemon&journey=add-daemon`;

let origin = '';

/** The scene: the real app built once (cached by its inputs) and served by the shared helper. */
const sceneHost = visualScene({ entry: scene });

beforeAll(async () => {
  origin = sceneHost.origin();
}, 120_000);

/** The look the journey is walked in: a phone in dark. */
const LOOK = { width: 390, height: 844, dark: true } as const;

const newDevice = async (): Promise<BrowserContext> => {
  const browser = await sharedChromium();
  const context = await browser.newContext({
    viewport: { width: LOOK.width, height: LOOK.height },
    colorScheme: 'dark',
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    // No network: only the scene's own origin answers. Loopback goes straight to the scene; every other address runs into a proxy
    // that nobody listens on (port 9). The old `context.route('**/*')` sent each of the page's ~2,800 module requests up to this
    // process and back, which cost 0.4-1.5 s a page load. The first test proves both halves with a real fetch.
    proxy: { server: 'http://127.0.0.1:9', bypass: '127.0.0.1,localhost' },
  });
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

/**
 * The real flow, from the last machine step into project setup: the name is saved, Next lands on "Your first ferret". The page
 * already shows the app, so the flow's address is entered the way the app's own links enter it (a history entry the router reads on
 * `popstate`), not by loading the whole app again (2,800 module requests, ~2.6 s).
 */
const intoProjectSetup = async (tab: Page): Promise<void> => {
  await tab.evaluate(address => {
    window.history.pushState(null, '', address);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, FLOW);
  await reach(tab, 'onboarding.name');
  await tab.getByLabel('Machine name').last().fill('harbor-lamp');
  await pageSettled(tab);
  await tab.locator('[data-step-next]').click();
  await reach(tab, 'projects.first-ferret');
};

/**
 * A page the app has OPENED and finished deciding about: its route is a machine's (`/d/…`), its requests are answered and it has
 * stopped changing. The relaunch rule is one effect that runs when the opened app's route first becomes a machine's home, so a
 * takeover to the flow happens in that same commit; the settling (no request left, no change for 100 ms, two frames) comes after it.
 * This replaces `networkidle`, which waited 0.9-1.2 s of silence on top for nothing the page does.
 */
const opened = async (tab: Page): Promise<void> => {
  await tab.waitForFunction(() => location.pathname.startsWith('/d/'), undefined, { timeout: 30_000 });
  await settled(tab);
};

const pathOf = (tab: Page): string => new URL(tab.url()).pathname;

/** The device and the page the three tests hand on to one another. */
interface Journey {
  readonly context: BrowserContext;
  /** The relaunched page that test 2 leaves open on "Your first ferret" for test 3. */
  relaunched?: Page;
}
let journey: Journey | undefined;
/** The one device, closed after the last test whatever happened (a test that failed never hands the journey on). */
let device: BrowserContext | undefined;

const handedOn = (): Journey => {
  if (journey === undefined)
    throw new Error('the earlier test of this journey failed: the device it should leave is missing');
  return journey;
};

it('Start pressed while the message box is still loading: the ferret starts, once, when the box stands', async () => {
  const context = await newDevice();
  try {
    const page = await context.newPage();
    await page.goto(`${origin}/?late-box`);
    await opened(page);
    await intoProjectSetup(page);
    await pageSettled(page);
    const started = async (): Promise<number> =>
      await page.evaluate(
        () => (window as unknown as { __fake: { started: () => readonly unknown[] } }).__fake.started().length,
      );
    expect(await page.locator('[data-first-ferret-job] [data-live-editor]').count(), 'the box is not here yet').toBe(0);
    await page.locator('[data-step-next]').click();
    // The box is loading, so the page is never "settled" here: long enough for a start that would go past it.
    await page.waitForTimeout(500);
    expect(await started(), 'nothing is sent past the box, which may hold files').toBe(0);
    await Promise.all([
      page.waitForURL(/\/ferrets\/ferret-1\/chat/u, { timeout: 30_000 }),
      page.evaluate(() => (window as unknown as { __fake: { letBoxIn: () => void } }).__fake.letBoxIn()),
    ]);
    expect(await started(), 'one press, one ferret').toBe(1);
  } finally {
    await context.close();
  }
});

describe('project setup, one device walked from a fresh open to the first ferret', () => {
  afterAll(async () => {
    await device?.close();
    device = undefined;
    journey = undefined;
  });

  it('(c) a device that was never shown project setup opens its machine; (d) the page is the real one', async () => {
    const context = await newDevice();
    device = context;
    const fresh = await context.newPage();
    await fresh.goto(`${origin}/`);
    await opened(fresh);
    expect(pathOf(fresh), '(c) a device never shown project setup opens its machine').toBe(`/d/${MACHINE}`);
    expect(await fresh.locator('[data-flow-page], [data-flow-end]').count(), '(c) and is not in the flow').toBe(0);
    // The no-network rule holds: the scene's own origin answers, any other address is refused.
    const reach_ = async (url: string): Promise<boolean> =>
      await fresh.evaluate(
        async target =>
          await fetch(target, { mode: 'no-cors', cache: 'no-store' }).then(
            () => true,
            () => false,
          ),
        url,
      );
    expect(await reach_(`${origin}/`), "the scene's own origin answers").toBe(true);
    expect(await reach_('http://example.com/'), 'a foreign address by name is refused').toBe(false);
    expect(await reach_('http://93.184.216.34/'), 'a foreign address by number is refused').toBe(false);

    await intoProjectSetup(fresh);
    // The words as a person sees them. The first job's box is the shared message box (the chat's own live editor), drawn a moment after
    // the step stands, or today's plain textarea while none is offered: wait for the field, then for its words, and say how long each took.
    const field = fresh.locator('[data-first-ferret-job] [data-live-editor], [data-first-ferret-job] textarea').first();
    const asked = Date.now();
    await field.waitFor({ state: 'visible', timeout: 30_000 });
    const fieldMs = Date.now() - asked;
    const read = async (): Promise<string> =>
      await field.evaluate(box => (box instanceof HTMLTextAreaElement ? box.value : (box as HTMLElement).innerText));
    expect(fieldMs, '(d) the box stands within a moment of the step').toBeLessThan(10_000);
    expect(await read(), '(d) the first job is prefilled').toContain('five bullets');
    expect(
      await fresh.locator('[data-first-ferret-chip][aria-pressed="true"]').count(),
      '(d) one chip is pressed',
    ).toBe(1);
    expect(await fresh.locator('[data-step-next]').count(), '(d) one primary: the footer').toBe(1);
    expect((await fresh.locator('[data-step-next]').innerText()).trim(), '(d) its words').toBe('Start ferret');
    // No second START or Send beside the footer's one: the box carries no arrow of its own. Its small buttons may be there, and these are all of them.
    const boxButtons = await fresh
      .locator('[data-first-ferret-job] button')
      .evaluateAll(buttons =>
        buttons.map(button => button.getAttribute('aria-label') ?? button.textContent?.trim() ?? ''),
      );
    expect(boxButtons, "(d) the box's small buttons include its Add a photo, file or location").toContain(
      'Add a photo, file or location',
    );
    expect(
      boxButtons.filter(name => /^(start|send)/iu.test(name)),
      '(d) no second Start or Send in the box',
    ).toEqual([]);
    expect(await fresh.locator('[data-composer-send]').count(), '(d) the box draws no send arrow').toBe(0);
    expect(
      await fresh.locator('[data-onboarding-step-body="first-ferret"] button.kt-btn').count(),
      '(d) the page draws no button of its own',
    ).toBe(0);
    // The person leaves without an answer: the tab is closed; the device keeps its storage.
    await fresh.close();
    journey = { context };
  });

  it('(b) leaving mid-way: a relaunch from / is back on the step; (c) a deep link is never taken over', async () => {
    const { context } = handedOn();
    journey = undefined;
    const relaunch = await context.newPage();
    await relaunch.goto(`${origin}/`);
    await reach(relaunch, 'projects.first-ferret');
    expect(pathOf(relaunch), "(b) the relaunch is on the machine's setup flow").toBe(`/d/${MACHINE}/onboarding/setup`);
    expect(
      await relaunch.locator('[data-onboarding-step-body="first-ferret"]').count(),
      '(b) on "Your first ferret"',
    ).toBe(1);
    journey = { context, relaunched: relaunch };

    // The device was shown project setup and left it: a deep link to a machine page is still where the person asked to go.
    const deep = await context.newPage();
    await deep.goto(`${origin}/d/${MACHINE}/settings`);
    await deep.waitForSelector('[data-settings-open]', { timeout: 30_000 });
    await settled(deep);
    expect(pathOf(deep), '(c) a deep link is never taken over').toBe(`/d/${MACHINE}/settings`);
    await deep.close();
  });

  it('(d) Start ferret makes one project and one ferret and opens its conversation; a relaunch is not asked again', async () => {
    const { context, relaunched } = handedOn();
    if (relaunched === undefined)
      throw new Error('the earlier test of this journey failed: its relaunched page is missing');
    await pageSettled(relaunched);
    // Listened for from before the press: the machine's open item opens over the conversation by itself a moment later.
    await Promise.all([
      relaunched.waitForURL(/\/ferrets\/ferret-1\/chat/u, { timeout: 30_000 }),
      relaunched.locator('[data-step-next]').click(),
    ]);
    expect(
      await relaunched.locator('[data-flow-end]').count(),
      '(d) no end page between the step and the conversation',
    ).toBe(0);
    const fake = await relaunched.evaluate(() => {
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
    expect(fake.started, '(d) exactly one ferret was started').toHaveLength(1);
    expect(fake.registered, '(d) exactly one project was made').toBe(1);
    expect(fake.starts[0]?.body, "(d) in auto mode, in the person's folder").toMatchObject({
      mode: 'auto',
      folder: expect.stringContaining('/home/sam/'),
    });
    // The step is answered on this device: a relaunch is not asked again.
    await relaunched.close();
    const again = await context.newPage();
    await again.goto(`${origin}/`);
    await opened(again);
    expect(await again.locator('[data-flow-page], [data-flow-end]').count(), '(d) a relaunch is not asked again').toBe(
      0,
    );
  });
});
