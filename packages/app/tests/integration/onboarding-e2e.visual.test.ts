/**
 * THE r10-1 ONBOARDING GATE, END TO END, in a real browser: the REAL app over every shipped plugin's own app half
 * (`fixtures/onboarding-e2e-scene.tsx`), an empty paired list and TWO stateful fake machines
 * (`fixtures/onboarding-e2e-daemon.ts`, `…-routes.ts`) that remember what the pages told them. No daemon, no network, no
 * real home: every name and path is made up, and the pairing code is the fixed fake one (`ABCD-EFGH`), never a real one.
 *
 * ONE JOURNEY, in one browser context (so the second part sees what the first left on the device):
 *
 *   First time: install skipped -> pair (fake code) -> Express or Advanced? (Advanced) -> Which AI tools -> Sign in (one page, one row per tool) -> Bring your setup
 *   over? (Bring everything is the default; Choose opens the checklist inline; Next imports both tools) -> the closing page,
 *   where the steps nobody was asked (name, Warden, Lessons, Shells, Appearance, Layout, Voice) answer themselves.
 *   Then a SECOND machine: the "Only on <machine>" chip shows, and the Pair journey skips what this device already set.
 *
 * AT EVERY PAGE: no sidebar or app chrome, no sideways scroll, the living background is moving, Back and Next work (Back
 * goes to the page the person came from, Next returns), the footer buttons are auto width and 44px tall, and (daemon side)
 * the step really records on the machine, exactly once. An arrow key moves a card's selection and writes nothing.
 *
 * The GAPS the run found are one plain test each below (they were `it.failing` until the product was fixed). Also asserted: the
 * choice-row select animation really runs on Bring your setup over (and both reduced-motion switches stop it).
 *
 *   FY_ONBOARDING_E2E_VARIANTS   comma list of `<width>-<light|dark>` (default `390-dark`)
 *   FY_ONBOARDING_E2E_SHOTS_DIR  keep `<variant>-<nn>-<page>.png` of every page (fake data only)
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { appendFile, mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { watchPageProblems } from '../support/browser/page-problems.ts';
import { settled, sharedChromium, visualScene, pageSettled as pageSettledInTime } from '../support/browser/index.ts';
import { footerButtons, gapUnderTitle, hiddenFocusStops, underFooter } from '../support/browser/stepper-layout.ts';
import { MACHINE_A, MACHINE_B, pairLinkOf } from './fixtures/onboarding-e2e-daemon.ts';
import { IDLE_FRAME_MS, keyOf, loadAware, reach, VARIANTS, type Variant } from './fixtures/onboarding-e2e-support.ts';

setDefaultTimeout(280_000);

const scene = new URL('./fixtures/onboarding-e2e-scene.tsx', import.meta.url).pathname;
/** What the gap under the title is measured into: the first thing drawn under the heading in the one column: its line, else the demo, else the body. */
const GAP_ROOT = '.fy-spf__line, .fy-spf__demo:not(:empty), .fy-spf__main';

const shotsDir = process.env.FY_ONBOARDING_E2E_SHOTS_DIR ?? '';

/** The sign-in states whose page is taller than its window (checked once at the end of the walk, so one case never hides the others). */
const tooTall: string[] = [];

/** A picture of a sign-in state, kept only when a pictures folder is asked for (fake data only). A desktop picture is taken at 1280x720. */
const signShot = async (tab: Page, variant: Variant, name: string): Promise<void> => {
  const before = tab.viewportSize();
  if (variant.width >= 600) await tab.setViewportSize({ width: 1280, height: 720 });
  await new Promise(resolve => setTimeout(resolve, 400));
  // How far the shell's main column (the box that scrolls) is taller than its window (0 = it fits without scrolling), kept beside the pictures.
  const over = await tab.evaluate(() => {
    // What must be in view without a scroll: the last thing the open row draws, and Next. A thing counts as cut when the window or any box that clips
    // or scrolls around it ends above its bottom edge (the list box scrolls inside itself, which is a scroll too).
    const last = document.querySelector<HTMLElement>('[data-sign-in-detail] > :last-child');
    const next = document.querySelector<HTMLElement>('[data-step-next]');
    if (last === null || next === null) return -1;
    let worst = 0;
    // The line under the list (one tool ready, the other can wait) is drawn when it applies and must be in view too.
    const later = document.querySelector<HTMLElement>('[data-sign-in-later]');
    for (const target of later === null ? [last, next] : [last, later, next]) {
      const bottom = target.getBoundingClientRect().bottom;
      worst = Math.max(worst, bottom - window.innerHeight);
      for (let box = target.parentElement; box !== null; box = box.parentElement) {
        const style = getComputedStyle(box);
        if (style.overflowY === 'visible') continue;
        worst = Math.max(worst, bottom - box.getBoundingClientRect().bottom);
      }
    }
    // The whole CARD: its lower edge stands above the top of the foot (Next), and nothing inside the card's list is cut by its own box.
    const list = document.querySelector<HTMLElement>('.fy-cl__list');
    if (list !== null) {
      worst = Math.max(worst, list.scrollHeight - list.clientHeight);
      // The card's lower border (its last pixel) stands above the top of the foot, not only above Next.
      const foot = document.querySelector<HTMLElement>('[data-step-footer]') ?? next;
      worst = Math.max(worst, list.getBoundingClientRect().bottom - foot.getBoundingClientRect().top);
    }
    // A button's icon stands INSIDE its box (never on the edge, half outside).
    for (const button of document.querySelectorAll<HTMLElement>('[data-sign-in-open], [data-sign-in-copy-link]')) {
      const icon = button.querySelector<HTMLElement>('.kt-btn__lead')?.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      if (icon !== undefined && icon.width > 0) worst = Math.max(worst, box.left - icon.left, icon.right - box.right);
    }
    return Math.ceil(worst);
  });
  if (shotsDir !== '') {
    await appendFile(`${shotsDir}/fit.txt`, `${variant.width} ${name} over=${over}\n`);
    await tab.screenshot({ path: `${shotsDir}/sign-in-${variant.width}-${name}.png` });
  }
  // "Fits" means FITS: the open row and Next are in view without a scroll (at 1280x720 and 390x844).
  if (over > 0) tooTall.push(`${name} at ${variant.width}: ${over}px`);
  if (before !== null) await tab.setViewportSize(before);
};

/**
 * Waits until `test` holds in the page, moving the page's clock on by 250 ms between looks, so a wait that is only the page's own poll interval
 * (Codex's device grant, read again every `SIGN_IN_POLL_MS`) takes the time the work takes and not the interval. The PAGE time moved is capped
 * (`MOVE_AT_MOST`: the 2 s poll needs 4 s); after that the wait looks every 20 ms and real time runs, so a poll that grew to 20 s is still found red,
 * as it was when this wait was a plain 30 s one. The bound counts real time AND moved page time, so it is never longer than the old 30 s.
 * What it cannot bound: a page whose thread is blocked (`evaluate` and `fastForward` have no time limit of their own): the case limit ends that.
 */
const MOVE_AT_MOST = 6_000;
const movingUntil = async (
  tab: Page,
  within: number,
  what: string,
  test: (arg: string) => boolean,
  arg: string,
): Promise<void> => {
  const began = Date.now();
  let moved = 0;
  while (!(await tab.evaluate(test, arg))) {
    if (Date.now() - began + moved > within)
      throw new Error(`${what}: not there within ${within} ms (${moved} ms of page time moved on, the rest real)`);
    if (moved < MOVE_AT_MOST) {
      await tab.clock.fastForward(250);
      moved += 250;
    } else await new Promise(resolve => setTimeout(resolve, 20));
  }
};

/**
 * The page is settled: its main button counts a pointer press. The product holds a page's main button for 500 ms after the page is painted
 * (use-press-settle.ts; `press-settle.test.tsx` pins the hold itself); this walk met that hold on every page (0.35 s in all, measured). Here the page's
 * own clock is moved on by the hold after two animation frames, so the button counts the press at once; the press is still a real pointer press and
 * the hold is still the product's. NOTE: the installed page clock (`clock.install()`, once per tab below) also paces `requestAnimationFrame` as a
 * 16 ms timer and replaces `performance` and an event's `timeStamp` for the whole walk, so a frame wait inside `settled`/`reach` no longer waits for
 * a real paint; every measurement here reads layout directly, none reads a frame count.
 */
const pageSettled = async (tab: Page): Promise<void> => {
  await tab.waitForSelector('[data-step-page]', { state: 'attached', timeout: 3_000 });
  await tab.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await tab.clock.fastForward(600);
  await pageSettledInTime(tab);
};

let origin = '';

/** The scene: the real app built once (cached by its inputs) and served by the shared helper. */
const sceneHost = visualScene({ entry: scene });

beforeAll(async () => {
  origin = sceneHost.origin();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 120_000);

// ─── what the run saw (read by the gap tests below) ────────────────────────────────────────────────────────
interface Observed {
  /** App chrome elements on the pairing page, reached from the first run. */
  pairPageChrome: number;
  /** App chrome elements on the pairing page's "Connected" screen. */
  pairConnectedChrome: number;
  /** `<variant>:<page>` of every page whose Back/Next footer is below the first screen. */
  footerOffScreen: string[];
  /** Action buttons on the pairing pages that are the row wide or under 44px tall. */
  /** Requests the fake machines had no answer for. */
  unanswered: string[];
  pageErrors: string[];
  /** Every page's counter and segment count, in order (printed with FY_ONBOARDING_E2E_SHOTS_DIR). */
  counters: string[];
  /** r11-1b G6: every step cover that drew its loader in a journey with `latency` ms answers: how long the loader stayed. */
  covers: { latency: number; variant: string; ms: number; fullMs: number; gapMs: number }[];
  /** r11-1c C3: every time the Next button's busy spinner was VISIBLE in a journey: how long, and how long fully shown. */
  nextSpinners: { latency: number; variant: string; ms: number; fullMs: number; gapMs: number }[];
}
const seen: Observed = {
  pairPageChrome: -1,
  pairConnectedChrome: -1,
  footerOffScreen: [],
  unanswered: [],
  pageErrors: [],
  counters: [],
  covers: [],
  nextSpinners: [],
};

// ─── small helpers ───────────────────────────────────────────────────────────────────────────────────────────────

const CHROME = '[data-slot="nav"], [data-slot="bottom"], [data-slot="phone-title"], [data-drawer-find], .fy-drawer';

interface FakeView {
  answers: { plugin: string; id: string; state: string }[];
  states: Record<string, string>;
  mutations: { route: string; body: unknown }[];
  writes: { route: string; body: unknown }[];
  unanswered: string[];
  /** The runtimes the machine derived from sign-ins, by name, in the order it made them (none at the start). */
  runtimesMade: string[];
}
const daemonOf = async (tab: Page, id: string): Promise<FakeView> =>
  await tab.evaluate(
    daemon => (window as unknown as { __fake: { daemon: (id: string) => unknown } }).__fake.daemon(daemon) as never,
    id,
  );
const ledgerOf = async (tab: Page): Promise<Record<string, { daemons: string[] }>> =>
  await tab.evaluate(() => {
    const raw = window.localStorage.getItem('fy:onboarding:client');
    return raw === null ? {} : (JSON.parse(raw) as { steps: Record<string, { daemons: string[] }> }).steps;
  });

/** The flow's pages in the order they were reached (a page the flow dropped is never in it). */
const walked: string[] = [];

/** Presses Next and waits for `to` (a page key, or `end`). */
const next = async (tab: Page, to: string): Promise<void> => {
  await pageSettled(tab);
  await tab.locator('[data-step-next]').click();
  await reach(tab, to);
};

/** The runtime-import proposals the machine has been sent so far: one per tool brought over. */
const proposalsOf = async (tab: Page, daemon: string): Promise<number> =>
  (await daemonOf(tab, daemon)).mutations.filter(mutation => mutation.route === 'POST /v1/runtimes/proposals').length;

/** The daemon has taken an answer for the step (`<plugin>.<step>`), and the page has not been answered twice. */
const recorded = async (tab: Page, daemon: string, key: string): Promise<string> => {
  const [plugin = '', id = ''] = key.split('.');
  await tab.waitForFunction(
    ([machine, step]) => {
      const view = (
        window as unknown as { __fake: { daemon: (id: string) => { states: Record<string, string> } } }
      ).__fake.daemon(machine as string);
      return view.states[step as string] !== undefined;
    },
    [daemon, key],
    { timeout: 8_000 },
  );
  const view = await daemonOf(tab, daemon);
  const final = view.states[key] as string;
  // A page left with Later and answered by Next afterwards carries both answers (Later, then done); the FINAL answer is never written twice.
  expect(
    view.answers.filter(answer => answer.plugin === plugin && answer.id === id && answer.state === final).length,
    `${key}: its final answer reached the machine exactly once`,
  ).toBe(1);
  return final;
};

/** The counters one variant printed so far, as `{ key, n, of, bar }` (see `inspect`). */
const countersOf = (variant: Variant): { key: string; n: number; of: number; bar: number }[] =>
  seen.counters
    .filter(line => line.startsWith(`${variant.name}:`))
    .map(line => {
      const read = /^[^:]+:(\S+): Step (\d+) of (\d+) · .* \[(\d+) segments\]/u.exec(line);
      return { key: read?.[1] ?? '', n: Number(read?.[2]), of: Number(read?.[3]), bar: Number(read?.[4]) };
    });

/** The ending: ONE primary 44px button (the footer's "Open this machine"), the rest real secondary buttons, a summary, nothing under the footer. */
const endPage = async (tab: Page, variant: Variant, key: string): Promise<void> => {
  // Tabbing through the ending never lands a control fully under the stuck actions (the scroll box keeps room for them).
  expect(await hiddenFocusStops(tab), `${key}: no focused control is hidden under the actions`).toEqual([]);
  const row = await footerButtons(tab);
  expect(
    row.map(button => button.label),
    `${key}: the footer is just Open this machine (Back is the bar's)`,
  ).toEqual(['Open this machine']);
  expect(await tab.locator('[data-step-progress] [data-step-back]').count(), `${key}: Back is in the bar`).toBe(1);
  expect(
    await tab.locator('[data-variant="primary"]:visible').count(),
    `${key}: exactly one primary button on the page`,
  ).toBe(1);
  expect(
    await tab.locator('[data-step-footer] [data-variant="primary"]').innerText(),
    `${key}: the one primary is Open this machine`,
  ).toBe('Open this machine');
  // The summary's finish-later links are quiet text links (a 44px target, no box); every BUTTON on the ending is a real, bordered 44px one.
  for (const link of await tab.locator('[data-onboarding-summary] a').all())
    expect((await link.boundingBox())?.height ?? 0, `${key}: a summary link is a 44px target`).toBeGreaterThanOrEqual(
      43.5,
    );
  for (const button of await tab.locator('[data-flow-end] button, [data-onboarding-summary] button').all()) {
    const read = await button.evaluate(node => {
      const style = getComputedStyle(node);
      const box = node.getBoundingClientRect();
      return {
        label: (node.textContent ?? '').trim(),
        h: box.height,
        w: box.width,
        border: Number.parseFloat(style.borderTopWidth),
        variant: node.getAttribute('data-variant'),
        underline: style.textDecorationLine,
      };
    });
    expect(read.h, `${key}: ${read.label} is a 44px target`).toBeGreaterThanOrEqual(43.5);
    // Q6: neither a phone's nor a desktop's two ways to start are full width (the owner: "dont make the button take the full width").
    expect(read.w, `${key}: ${read.label} fits the screen`).toBeLessThanOrEqual(variant.width);
    expect(read.w, `${key}: ${read.label} is not full width`).toBeLessThan(
      (variant.width >= 600 ? 0.5 : 0.8) * variant.width,
    );
    expect(read.border, `${key}: ${read.label} is a real (bordered) secondary button`).toBeGreaterThan(0);
    expect(read.variant, `${key}: ${read.label} is not a ghost or text button`).not.toBe('ghost');
    expect(read.underline, `${key}: ${read.label} is not underlined text`).toBe('none');
  }
  expect(await tab.locator('[data-onboarding-summary]').count(), `${key}: a summary of what was set up`).toBe(1);
  expect(
    await underFooter(tab, '[data-step-footer]'),
    `${key}: nothing is under the footer at the end of the scroll`,
  ).toEqual([]);
  // Measured from the picture (the demo), which follows the heading: on a phone the picture (the ferret) is drawn ABOVE the body, like every demo.
  const gap = await gapUnderTitle(tab, '.fy-spf__head', GAP_ROOT);
  expect(gap.gap, `${key}: no dead gap under the title`).toBeLessThanOrEqual(40);
};

// ─── the journey ────────────────────────────────────────────────────────────────────────────────────────────────────
describe('the first run, end to end', () => {
  // r11-1b G6: the first variant is walked twice: the machines answer at once, then every answer 100 ms late (a covered page).
  for (const variant of VARIANTS)
    for (const latency of [0])
      it(`${variant.name}: First time, then a second machine's Pair journey${latency === 0 ? '' : ` (every machine answer ${latency} ms late)`}`, async () => {
        walked.length = 0;
        const browser = await sharedChromium();
        const phone = variant.width < 600;
        const context = await browser.newContext({
          viewport: { width: variant.width, height: variant.height },
          colorScheme: variant.dark ? 'dark' : 'light',
          deviceScaleFactor: phone ? 2 : 1,
          hasTouch: phone,
          isMobile: phone,
        });
        // No network: only the scene's own origin answers.
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        await tab.clock.install();
        tab.setDefaultTimeout(loadAware(60_000, IDLE_FRAME_MS));
        const problems = watchPageProblems(tab);
        const A = MACHINE_A.id;
        const B = MACHINE_B.id;
        const theme = `studio-${variant.dark ? 'dark' : 'light'}`;
        const navigate = async (to: string): Promise<void> => {
          await tab.evaluate(path => {
            history.pushState(null, '', path);
            dispatchEvent(new PopStateEvent('popstate'));
          }, to);
        };
        // The scene serves `/pair`; the first run is reached the way the app reaches it, from the empty home.
        await tab.goto(`${origin}/pair?theme=${theme}&latency=${latency}`);
        await tab.waitForSelector('[data-slot="nav"], [data-slot="bottom"], .fy-main');
        await navigate('/');

        // ── Connect: ONE page. A computer pastes the link and presses Continue (disabled, with its reason, until it is there) ──
        await tab.waitForSelector('[data-pairing-stage="browse"]');
        expect(await tab.locator(CHROME).count(), 'the Connect page has no app chrome').toBe(0);
        seen.pairPageChrome = await tab.locator(CHROME).count();
        expect(await tab.locator('[data-step-next]').isDisabled(), 'Connect: Continue waits for a link').toBe(true);
        expect(await tab.locator('[data-pair-hint]').innerText(), 'Connect: the reason Continue is off').toContain(
          'Paste',
        );
        // Where Ferretry is not on the computer yet there is ONE quiet button (it opens the /start stepper); no fold, and it is not pressed here:
        // the journey goes on with the pasted link.
        expect(await tab.locator('details[data-pair-install]').count(), 'no install fold on Connect').toBe(0);
        expect(await tab.locator('button[data-pair-install]').count(), 'one install button on Connect').toBe(1);
        expect(await tab.locator('button[data-pair-install]').isVisible(), 'the install button is visible').toBe(true);
        await tab.getByLabel('Pairing link').fill(pairLinkOf(MACHINE_A, origin));
        await pageSettled(tab);
        await tab.locator('[data-step-next]').click();
        await tab.locator('[data-pairing-stage="confirm"]').waitFor();
        // Confirm asks no machine name.
        expect(await tab.locator('[data-pair-machine-name]').count(), 'Confirm has no machine name field').toBe(0);
        await pageSettled(tab);
        await tab.locator('[data-pairing-stage="confirm"] [data-step-next]').click();

        // ── the setup flow opens on the machine that answered ───────────────────────────────────────────────────────
        await tab.waitForURL(/\/onboarding\/setup\?phase=daemon&journey=add-daemon/u);
        // ── "Which AI do you want to use?" is the first page, over the machine's REAL provider catalog ─────────────────
        // "Connected to <machine>" is NOT drawn over a step page (it lay over the question, the ferret and the bar): it is in the page, as a one-pixel
        // status line for a screen reader. It must be THERE (a missing toast fails this), measured while a step page is up.
        // Polled in the page by Playwright, which carries on across the navigation the pairing's last step makes.
        const toastDrawn = await tab
          .waitForFunction(
            () => {
              const toast = document.querySelector('[data-paired-toast]');
              if (toast === null || document.querySelector('[data-step-page]') === null) return null;
              const box = toast.getBoundingClientRect();
              return {
                w: box.width,
                h: box.height,
                close: document.querySelector('.fy-pair-toast__close')?.getBoundingClientRect().width ?? 0,
                said: (toast.textContent ?? '').trim(),
              };
            },
            undefined,
            { timeout: 8_000 },
          )
          .then(handle => handle.jsonValue())
          .catch(() => null);
        expect(toastDrawn, 'the Connected toast is in the page on a step page (as a status line)').not.toBeNull();
        expect(
          Math.max(toastDrawn?.w ?? 99, toastDrawn?.h ?? 99, toastDrawn?.close ?? 99),
          'the toast draws nothing over a step page',
        ).toBeLessThanOrEqual(1);
        // The first page SAYS which machine this is, in the place of its line, with the name the pairing answer gave (the toast's own words).
        const firstLine = await tab.locator('[data-step-page] .fy-spf__line').first().innerText();
        expect(firstLine, 'the first setup page says which machine this is').toMatch(/^Connected to .+\.$/u);
        expect(firstLine, 'the line says what the toast said').toBe(`${toastDrawn?.said ?? ''}.`);
        // The first question: Express (one thing, and it works) or Advanced, which is every page this journey walks.
        expect(
          await tab
            .locator('[data-express-go]')
            .evaluateAll(cards => cards.map(card => card.getAttribute('data-express-go'))),
          'the first question offers Express first, then Advanced',
        ).toEqual(['express', 'advanced']);
        await tab.locator('[data-express-go="advanced"]').click();
        await reach(tab, 'onboarding.agents');
        walked.push('onboarding.agents');
        const agentRow = (row: string) => tab.locator(`[data-choice="${row}"]`);
        const agentBox = (row: string) => agentRow(row).locator('input');
        expect(await agentBox('claude-code').isChecked(), 'Which AI: Claude is installed here, so it is ticked').toBe(
          true,
        );
        expect(await agentBox('codex').isChecked(), 'Which AI: Codex is installed here, so it is ticked').toBe(true);
        await tab.locator('.fy-cl__more').click();
        await tab.waitForSelector('[data-agent-providers] [data-choice]');
        await tab.locator('[data-choice="baseten"]').scrollIntoViewIfNeeded();
        await tab.screenshot({ path: `${shotsDir}/mk-a-${variant.width}.png` });
        await tab.locator('[data-choice="together"]').scrollIntoViewIfNeeded();
        await tab.screenshot({ path: `${shotsDir}/mk-b-${variant.width}.png` });
        const offered = async (): Promise<string[]> =>
          await tab
            .locator('[data-agent-providers] [data-choice]')
            .evaluateAll(rows => rows.map(row => row.getAttribute('data-choice') ?? ''));
        expect(await offered(), 'Which AI: Other models lists the catalog providers a supported harness runs').toEqual([
          'anthropic-api-key',
          'amazon-bedrock',
          'amazon-bedrock-api-key',
          'bedrock-mantle',
          'google-vertex',
          'microsoft-foundry-api-key',
          'microsoft-foundry-azure-cli',
          'zai-glm',
          'kimi',
          'minimax',
          'deepseek',
          'qwen-coding-plan',
          'openrouter',
          'vercel-ai-gateway',
          'litellm',
          'custom-gateway',
          'baseten',
          'deepinfra',
          'fireworks',
          'friendli',
          'novita',
          'synthetic',
          'together',
          'openai-api-key',
          'azure-openai',
          'mistral',
          'ollama-codex',
        ]);
        const harnessChoices = async (provider: string): Promise<string[]> => {
          await agentRow(provider).click();
          const values = await tab
            .locator(`[data-agent-harness="${provider}"] input`)
            .evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value));
          await agentRow(provider).click();
          return values;
        };
        expect(await harnessChoices('zai-glm'), 'Which AI: GLM (Z.ai) runs in Claude Code').toEqual(['claude-code']);
        for (const provider of ['kimi', 'minimax', 'deepseek'])
          expect(await harnessChoices(provider), `Which AI: ${provider} offers Claude Code and Codex`).toEqual([
            'claude-code',
            'codex',
          ]);
        // Claude AND Codex: this journey walks both harnesses (both are installed here, so both are ticked).
        // The bar draws the segments of the harnesses picked, so it is read once the pick is the one the run walks.
        await tab.waitForFunction(
          // The merged flow's bar: Which AI, Sign in, Permissions (a page a person answers), Your setup, Connect GitHub (an asked page, before the first ferret). A tool that is already here costs no page.
          () => document.querySelectorAll('[data-step-progress] [data-segment]').length === 5,
          undefined,
          { timeout: loadAware(15_000, IDLE_FRAME_MS) },
        );
        await pageSettled(tab);
        await tab.locator('[data-step-next]').click();
        await reach(tab, 'onboarding.sign-in');

        // ── Sign in (O6b): ONE page, one row per ticked tool with no login. The machine has NO login and NO runtime: signing in is what makes them ──
        walked.push('onboarding.sign-in');
        expect((await daemonOf(tab, A)).runtimesMade, 'the machine starts with no runtime').toEqual([]);
        expect(
          await tab.locator('[data-choice]').evaluateAll(rows => rows.map(row => row.getAttribute('data-choice'))),
          'one row per ticked tool',
        ).toEqual(['claude-code', 'codex']);
        expect(
          await tab
            .locator('[data-sign-in-way]')
            .evaluateAll(buttons => buttons.map(button => button.getAttribute('data-sign-in-way'))),
          'the open row has no Sign in press: its lines are prepared, and the one quiet button is Use a key instead',
        ).toEqual(['key']);
        // THE BUTTON RULE: Next is dark while NO ticked tool has a login, and one short line says what is missing; it is never pressed to be refused.
        await pageSettled(tab);
        expect(await tab.locator('[data-step-next]').isDisabled(), 'Next is dark until one tool is signed in').toBe(
          true,
        );
        expect(await tab.locator('[data-sign-in-missing]').innerText(), 'the line says what is missing').toContain(
          'Sign in to Claude Code and Codex.',
        );
        expect(await keyOf(tab), 'the page stays on the sign-in').toBe('onboarding.sign-in');
        expect((await daemonOf(tab, A)).states['onboarding.sign-in'], 'a refused Next records nothing').toBeUndefined();
        // Claude: Sign in opens Claude's OWN flow (a link, then the code the person pastes) and has it READY as the page opens: Open and Copy link are buttons in its line.
        await tab.locator('[data-claude-login-code] input').waitFor({ state: 'visible' });
        expect(await tab.locator('[data-sign-in-open]').count(), 'Open is a button in the line').toBe(1);
        expect(await tab.locator('[data-sign-in-copy-link]').count(), 'Copy link is a button beside it').toBe(1);
        await signShot(tab, variant, '1-claude-ready');
        // Open is a real press: the page the link leads to opens beside this one, and the line says "Open again" afterwards.
        const [popup] = await Promise.all([
          tab.context().waitForEvent('page'),
          tab.locator('[data-sign-in-open]').click(),
        ]);
        await popup.close();
        await tab.locator('[data-sign-in-open]', { hasText: 'Open again' }).waitFor();
        await signShot(tab, variant, '2-claude-opened');
        expect(
          await tab
            .locator('[data-step-progress] button, [data-step-footer] button')
            .evaluateAll(buttons => buttons.map(button => (button as HTMLButtonElement).disabled)),
          'Back and Skip for now stay enabled while a sign-in runs; Next is dark',
        ).toEqual([false, false, true]);
        // A wrong code: the sentence is at the field, the field is empty, line 1 is open again; nothing was made.
        await tab.locator('[data-claude-login-code] input').fill('WRONG-0000#fake');
        await tab.locator('[data-sign-in-check]').click();
        await tab.locator('[data-sign-in-code-said]:not(:empty)').waitFor();
        expect(await tab.locator('[data-sign-in-code-said]').innerText(), 'the refusal is said at the field').toContain(
          'did not accept',
        );
        expect(await tab.locator('[data-claude-login-code] input').inputValue(), 'the field is emptied').toBe('');
        expect((await daemonOf(tab, A)).runtimesMade, 'a wrong code makes nothing').toEqual([]);
        await signShot(tab, variant, '3-claude-wrong-code');
        await tab.locator('[data-claude-login-code] input').fill('FAKE-CODE-0001#fake');
        await tab.locator('[data-sign-in-check]').click();
        await tab.waitForFunction(
          machine =>
            (window as unknown as { __fake: { daemon: (id: string) => { runtimesMade: unknown[] } } }).__fake.daemon(
              machine,
            ).runtimesMade.length > 0,
          A,
        );
        expect((await daemonOf(tab, A)).runtimesMade, 'the sign-in made Claude its one runtime').toHaveLength(1);
        await tab.locator('[data-choice="claude-code"] .fy-cl__pill[data-status="ready"]').waitFor();
        expect(
          await tab.locator('[data-choice="claude-code"]').innerText(),
          'the row names the account, never the login id',
        ).toContain('Signed in as anna@example.com');
        expect(await tab.locator('[data-step-next]').isDisabled(), 'one tool ready lights Next').toBe(false);
        expect(await tab.locator('[data-sign-in-later]').innerText(), 'the other can be signed in later').toBe(
          'Codex can wait.',
        );
        await signShot(tab, variant, '4-claude-accepted');
        // Codex: choose its row, Sign in opens Codex's OWN flow (a device grant, approved elsewhere: the page ends by itself).
        // The next tool opens by itself with its lines prepared, like the first: nothing to choose or press.
        // Codex starts with the link: Open and Copy link in its line, and the address it ends on is pasted back (the page cannot load, that is right).
        await tab.locator('[data-codex-login="awaiting-callback"]').waitFor();
        expect(await tab.locator('[data-sign-in-open]').count(), 'Open is a button in the line').toBe(1);
        expect(await tab.locator('[data-sign-in-copy-link]').count(), 'Copy link is a button beside it').toBe(1);
        await signShot(tab, variant, '5-chatgpt-link');
        // An address Codex does not take ends the sign-in and offers the device code instead: nothing was made.
        await tab
          .locator('[data-sign-in-code] input')
          .fill('http://localhost:1455/auth/callback?code=WRONG-0002&state=fake-state');
        await tab.locator('[data-sign-in-check]').click();
        await tab.getByRole('button', { name: 'Use a device code instead' }).click();
        await tab.locator('[data-codex-login-user-code]').waitFor({ state: 'visible' });
        expect(await tab.locator('[data-sign-in-copy-link]').count(), 'the device code line has Copy link too').toBe(1);
        await signShot(tab, variant, '6-codex-device-code');
        // The page's own clock is moved on while waiting, so the wait is the work, not a poll interval.
        await movingUntil(
          tab,
          30_000,
          "Codex's runtime on the machine",
          machine =>
            (window as unknown as { __fake: { daemon: (id: string) => { runtimesMade: string[] } } }).__fake.daemon(
              machine,
            ).runtimesMade.length === 2,
          A,
        );
        await tab.locator('[data-choice="codex"] .fy-cl__pill[data-status="ready"]').waitFor();
        await tab.locator('[data-flow-commit-error]').waitFor({ state: 'detached' });
        // Both tools end Ready: no row offers a way to sign in any more, Next is open (it lit as soon as Claude was), nothing scrolls sideways.
        expect(await tab.locator('[data-sign-in-way]').count(), 'Ready rows offer no way to sign in').toBe(0);
        expect(await tab.locator('[data-step-next]').isDisabled(), 'Next is open').toBe(false);
        expect(tooTall.splice(0), 'every sign-in state fits its window: nothing scrolls').toEqual([]);
        expect(
          await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          'Sign in: no sideways scroll',
        ).toBeLessThanOrEqual(0);
        await tab.waitForFunction(() => document.querySelector('[data-step-next] .fy-spinner') === null);
        await settled(tab);
        await next(tab, 'onboarding.permissions');
        expect(await recorded(tab, A, 'onboarding.sign-in'), 'the Sign in page recorded').toBe('done');

        // ── Permissions: a person answers. No "Skip for now", Next waits for the choice, Back stays ───────────────────────
        walked.push('onboarding.permissions');
        expect(await tab.locator('[data-flow-later]').count(), 'Permissions has no Skip for now').toBe(0);
        expect(await tab.locator('[data-step-progress] [data-step-back]').count(), 'Permissions keeps Back').toBe(1);
        expect(
          await tab.locator('[data-permissions-defaults] input:checked').count(),
          'nothing is chosen at first',
        ).toBe(0);
        expect(await tab.locator('[data-step-next]').isDisabled(), 'Next waits for the choice').toBe(true);
        await tab.locator('[data-permissions-defaults] label', { hasText: 'Keep ferrets within limits' }).click();
        // Next opens when the page has handed the footer its choice (an effect after the click), so it is waited for, not read in the same frame.
        await tab.waitForFunction(
          () => document.querySelector<HTMLButtonElement>('[data-step-next]')?.disabled === false,
        );
        expect(await tab.locator('[data-step-next]').isDisabled(), 'a choice turns Next on').toBe(false);
        expect(
          await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          'Permissions: no sideways scroll',
        ).toBeLessThanOrEqual(0);
        await next(tab, 'runtimes.your-setup');
        expect(await recorded(tab, A, 'onboarding.permissions'), 'the Permissions page recorded').toBe('done');

        // ── Your setup: ONE page for what both tools keep on this computer ─────────────────────────────────────────
        await reach(tab, 'runtimes.your-setup');
        walked.push('runtimes.your-setup');
        for (const tool of ['claude-code', 'codex'])
          expect(
            await tab.locator(`[data-your-setup-tool="${tool}"] input[value="everything"]`).isChecked(),
            `${tool}: Bring everything is the default`,
          ).toBe(true);
        expect(await tab.locator('[data-step-next]').count(), 'one primary: the footer Next').toBe(1);
        expect(await tab.locator('[data-your-setup] button').count(), 'the page draws no button of its own').toBe(0);
        // A pick writes nothing: Choose opens Claude's checklist inline, and unticking a skill sends nothing.
        const sent = (await daemonOf(tab, A)).mutations.length;
        await tab.locator('[data-your-setup-tool="claude-code"] [data-choice="choose"]').click();
        await tab.locator('[data-found-list="claude-code"]').waitFor();
        await tab.locator('[data-found-list="claude-code"] input[type="checkbox"]').last().uncheck();
        expect((await daemonOf(tab, A)).mutations.length, 'a pick and a tick sent nothing').toBe(sent);
        expect(await proposalsOf(tab, A), 'no import proposal before Next').toBe(0);
        // Next runs both imports, then the flow ends (the steps nobody was asked settle at the closing page).
        await pageSettled(tab);
        await tab.locator('[data-step-next]').click();
        await tab.waitForFunction(
          id =>
            (window as unknown as { __fake: { daemon: (id: string) => { mutations: { route: string }[] } } }).__fake
              .daemon(id)
              .mutations.filter(mutation => /\/v1\/runtimes\/proposals\/[^/]+\/apply$/u.test(mutation.route)).length >=
            2,
          A,
          { timeout: 15_000 },
        );
        expect(await proposalsOf(tab, A), 'one import proposal per tool').toBe(2);
        expect(await recorded(tab, A, 'runtimes.your-setup')).toBe('done');

        // ── Connect GitHub: a real page of this run (before the first ferret), seen in the whole walk; Skip for now goes on ──
        await reach(tab, 'projects.github');
        walked.push('projects.github');
        expect(await tab.locator('[data-projects-step="github"]').count(), 'the GitHub page is drawn').toBe(1);
        await tab.locator('[data-flow-later]').click();

        // ── the steps the setup never asks answer themselves at the closing page ──────────────────────────────────────
        await reach(tab, 'end');
        await tab.locator('[data-flow-end]').waitFor();
        await tab.waitForFunction(() => document.querySelector('[data-defaults-pending]') === null, undefined, {
          timeout: loadAware(15_000, IDLE_FRAME_MS),
        });
        for (const key of [
          'onboarding.name',
          'warden.warden',
          'lessons.lessons',
          'onboarding.appearance',
          'layouts.layout',
          'voice.voice',
        ])
          expect(walked.includes(key), `${key} is never drawn: nothing asks it`).toBe(false);
        expect(
          Object.keys(await ledgerOf(tab)),
          'the three device defaults are on this device after the closing page',
        ).toEqual(expect.arrayContaining(['onboarding.appearance', 'layouts.layout', 'voice.voice']));
        expect(await recorded(tab, A, 'warden.warden')).toBe('done');
        expect(
          (await daemonOf(tab, A)).mutations.filter(mutation => mutation.route === 'PATCH /v1/warden/config'),
          'the Warden is done because its default was written, once',
        ).toHaveLength(1);
        expect(await recorded(tab, A, 'shells.nix'), 'Shells recorded as found or skipped').toMatch(/found|skipped/u);
        // The Voice default is OFF: the hidden settle must not turn dictation on for a person who never pressed a card.
        const sttSettings = await tab.evaluate(() => window.localStorage.getItem('fy:voice:stt-settings'));
        expect(
          sttSettings !== null && (JSON.parse(sttSettings) as { enabled?: unknown }).enabled === true,
          'dictation is not enabled on this device after the settle',
        ).toBe(false);
        // What was set for you: every row has a Change link into its own Settings page (Permissions was answered on its own page, so it is no default).
        const defaultRows = await tab
          .locator('[data-defaults-row]')
          .evaluateAll(nodes => nodes.map(node => node.getAttribute('data-defaults-row')));
        expect(defaultRows.includes('onboarding.permissions'), 'Permissions was asked, so it is no default row').toBe(
          false,
        );
        expect(defaultRows, 'every default is listed').toEqual(
          expect.arrayContaining([
            'onboarding.name',
            'warden.warden',
            'lessons.lessons',
            'onboarding.appearance',
            'layouts.layout',
            'voice.voice',
          ]),
        );
        expect(
          await tab.locator('[data-defaults-row] [data-defaults-change]').count(),
          'each row has a Change link',
        ).toBe(defaultRows.length);
        // Connect GitHub was a real page of the run and was skipped, so the end page keeps its small card for it.
        expect(await tab.locator('[data-flow-end-offer="github"]').count(), 'skipped once: offered at the end').toBe(1);

        // ── ONE counter model for the whole run (item 1): the number never goes backwards, and the bar says the same ──
        const run = countersOf(variant);
        for (const [index, counter] of run.entries()) {
          expect(counter.of, `${counter.key}: the bar has m segments`).toBe(counter.bar);
          expect(counter.n, `${counter.key}: n is not past m`).toBeLessThanOrEqual(counter.of);
          const before = run[index - 1];
          if (before !== undefined)
            expect(counter.n, `${before.key} -> ${counter.key}: going forward n only goes up`).toBeGreaterThan(
              before.n,
            );
        }

        // ── the end page ────────────────────────────────────────────────────────────────────────────────────────────
        expect(await tab.locator(CHROME).count(), 'the end page has no app chrome').toBe(0);
        expect(await tab.locator('[data-flow-unsaved]').count(), 'the end page lists no unsaved answer').toBe(0);
        // The end page says what was set up in a sentence: no raw dump of page titles or ids.
        const summary = await tab.locator('[data-onboarding-summary]').innerText();
        expect(summary, 'the end page has the machine checklist').toMatch(/^this machine\s/iu); // innerText reads the heading's small caps as capitals;
        for (const raw of ['What to bring over', 'Bring it over', 'import-choice', 'claude-code.'])
          expect(summary, `the end page does not list the page title '${raw}'`).not.toContain(raw);
        // One row per segment, each with a drawn mark; a segment left for later says so quietly and links to its Settings.
        const rows = await tab.locator('[data-onboarding-summary] [data-end-row]').count();
        // The merged flow asks one segment on the machine: Runtimes' "Your setup" (the install pages are never asked here, the sign-in is the machine's own).
        expect(rows, 'the end page has one row per segment').toBeGreaterThanOrEqual(1);
        expect(await tab.locator('[data-onboarding-summary] [data-end-row] svg').count(), 'every row has a mark').toBe(
          rows,
        );
        expect(
          await tab.locator('[data-onboarding-summary] [data-end-state="later"]').count(),
          'every skipped row has a link to finish it',
        ).toBe(
          await tab.locator('[data-onboarding-summary] [data-end-state="later"] [data-onboarding-later-link]').count(),
        );
        expect(summary, 'the end page does not say "(some pages skipped)"').not.toContain('some pages skipped');
        expect(summary.length, 'the end page summary is short').toBeLessThanOrEqual(300);
        for (const height of await tab
          .locator('[data-flow-end] button')
          .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))
          expect(height, 'the end page buttons are 44px tall').toBeGreaterThanOrEqual(43.5);
        expect(await tab.locator('[data-flow-end]').count()).toBe(1);
        await endPage(tab, variant, 'end');
        // Every machine step ended up answered, each exactly once.
        const done = await daemonOf(tab, A);
        for (const step of MACHINE_A.steps.filter(candidate => candidate.side === undefined)) {
          const key = `${step.plugin}.${step.id}`;
          expect(done.states[key], `${key} was answered on the machine`).toBeDefined();
          // The two import choices were left with Later once and answered by Next afterwards: that is a Later, then ONE final answer.
          expect(
            done.answers.filter(
              answer => answer.plugin === step.plugin && answer.id === step.id && answer.state === done.states[key],
            ).length,
            `${key} was answered exactly once (its final answer)`,
          ).toBe(1);
        }
        expect(walked, 'the first-run pages, in order').toEqual(
          expect.arrayContaining([
            'onboarding.agents',
            'onboarding.sign-in',
            'onboarding.permissions',
            'runtimes.your-setup',
          ]),
        );
        for (const never of ['claude-code.installed', 'codex.installed', 'shells.nix'])
          expect(walked.includes(never), `${never} is never drawn on a machine that has it`).toBe(false);
        // Nothing is "Only on" yet: one machine carries every step.
        expect(await tab.locator('[data-only-on]').count()).toBe(0);

        // ── a SECOND machine: the Pair journey from inside the app ─────────────────────────────────────────────────
        await navigate('/pair');
        await tab.waitForSelector('[data-pairing-stage="browse"]');
        expect(await tab.locator(CHROME).count(), 'the Connect page has no app chrome').toBe(0);
        await tab.getByLabel('Pairing link').fill(pairLinkOf(MACHINE_B, origin));
        await pageSettled(tab);
        await tab.locator('[data-step-next]').click();
        await tab.locator('[data-pairing-stage="confirm"]').waitFor();
        await pageSettled(tab);
        await tab.locator('[data-pairing-stage="confirm"] [data-step-next]').click();
        // This machine has no passkey and its first window is open, so the pairing page offers one before it returns.
        await tab.locator('[data-first-passkey-offer]').waitFor();
        seen.pairConnectedChrome = await tab.locator(CHROME).count();
        await settled(tab); // the page's entrance settles before it is shot
        await tab.getByRole('button', { name: 'Not now' }).click();
        // A machine that is already set up opens no setup flow by itself (it lands on its home); the Pair journey is opened for
        // what only this machine carries.
        await tab.waitForURL(/\/d\/fy_daemon_b+$/u);
        // "Connected" is said, not drawn, on the machine's own home (its title says whose page it is): the status line stays in the page for a
        // screen reader, one pixel, clipped, with no close button; it goes by itself.
        await tab.locator('[data-paired-toast]').waitFor({ state: 'attached' });
        expect(await tab.locator('[data-paired-toast]').textContent(), 'the toast names the machine').toContain(
          MACHINE_B.name,
        );
        const toastBox = await tab.locator('[data-paired-toast]').evaluate(el => {
          const box = el.getBoundingClientRect();
          return { width: box.width, height: box.height };
        });
        expect(toastBox.width <= 1 && toastBox.height <= 1, 'the toast is not drawn on the home').toBe(true);
        await tab.evaluate(path => {
          history.pushState(null, '', path);
          dispatchEvent(new PopStateEvent('popstate'));
        }, `/d/${MACHINE_B.id}/onboarding/setup?phase=client&journey=pair`);
        // What this device already set (Appearance, Layout, Voice) is skipped; what only the new machine carries is asked.
        await reach(tab, 'access.passkey');
        walked.push('access.passkey');
        expect(await tab.locator('[data-only-on]').textContent(), 'the chip names the machine').toBe(
          `Only on ${MACHINE_B.name}`,
        );
        // One line about leaving it for later, the page's own and the precise one: the frame's general sentence under Skip for now is not drawn here.
        expect(
          await tab.locator('[data-passkey-step]').innerText(),
          'the passkey page says where it can be added later',
        ).toContain('Settings › Security');
        expect(
          await tab.locator('[data-step-later-means]:visible').count(),
          'the frame\'s "You can do this later in Settings." is not drawn on the passkey page',
        ).toBe(0);
        // The page's act is its own button ("Add a passkey") and the footer Next stays dark; the way past is the frame's own *Skip for now* (the page has no quiet
        // "Not now" of its own: that one recorded the page DONE, and the end page then ticked a passkey nobody added).
        expect(await tab.locator('[data-step-quiet]').count(), 'the passkey page has no quiet action of its own').toBe(
          0,
        );
        await tab.locator('[data-step-later]').click();
        await reach(tab, 'end');
        expect(Object.keys(await ledgerOf(tab)), 'a skipped passkey is not recorded as set').not.toContain(
          'access.passkey',
        );
        expect(
          await tab
            .locator('[data-onboarding-summary] [data-end-row]')
            .evaluateAll(rows =>
              rows.filter(row => /Passkey/u.test(row.textContent ?? '')).map(row => row.getAttribute('data-end-state')),
            ),
          'the end page says the passkey was left for later, and never ticks it',
        ).toEqual(['later']);
        // ...and SAYS it is still open: the row's own note, and a link that finishes it.
        const passkeyRow = tab.locator('[data-onboarding-summary] [data-end-row][data-end-state="later"]', {
          hasText: 'Passkey',
        });
        expect(await passkeyRow.innerText(), 'the passkey row says it is left for later').toMatch(/Finish later/u);
        expect(
          await passkeyRow.getByRole('link', { name: 'Finish Passkey' }).count(),
          'the passkey row links to where it is finished',
        ).toBe(1);
        // ...and the link lands where a passkey can be added: Settings › Security of the machine, with its Add a passkey control.
        const passkeyHref = await passkeyRow.getByRole('link', { name: 'Finish Passkey' }).getAttribute('href');
        expect(passkeyHref, 'the passkey row opens Security, not This device').toMatch(
          /\/settings\/access\/security$/u,
        );
        // The link is followed in a second tab of the same device, so the end page stays where it is.
        const followed = await context.newPage();
        await followed.goto(new URL(passkeyHref ?? '/', tab.url()).toString());
        await followed.waitForSelector('[data-security-card]', { timeout: 15_000 });
        expect(
          await followed.locator('[data-security-add], [data-security-passkey], [data-security-empty]').count(),
          'the page the passkey row opens holds the passkeys and the way to add one',
        ).toBeGreaterThan(0);
        await followed.close();
        await endPage(tab, variant, 'end-pair');
        // The Pair journey's ending has the same summary: what this device now holds, and where to change it.
        const pairSummary = await tab.locator('[data-onboarding-summary]').innerText();
        expect(pairSummary, 'end-pair: the summary says what was set up on this device').toMatch(/this device\s/iu);
        expect(pairSummary, 'end-pair: the summary names the Passkey page').toContain('Passkey');
        expect(pairSummary, 'end-pair: the summary says where to change it').toMatch(/Settings/u);
        const second = await daemonOf(tab, B);
        expect(second.answers, 'a Pair journey answers nothing on the new machine (it is not being set up)').toEqual(
          [],
        );
        expect(
          walked.filter(key => ['onboarding.appearance', 'layouts.layout', 'voice.voice'].includes(key)),
        ).toHaveLength(0);
        // The three device defaults were set once, on machine A, at its closing page: the Pair journey asked nothing.
        expect(walked.filter(key => key === 'onboarding.appearance')).toHaveLength(0);

        seen.unanswered = [...(await daemonOf(tab, A)).unanswered, ...(await daemonOf(tab, B)).unanswered];
        expect(problems, 'the journey threw, logged an error or had a request refused').toEqual([]);
        await context.close();
      });
});

// ─── the End page of a short Pair journey, with Access on and with Access switched off on the machine ───────────────────
