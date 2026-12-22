/**
 * THE FIRST RUN IS ROUND-SAFE, PAGE BY PAGE (owner ask &B210; PR 2559 review: "first-run onboarding/setup"). The REAL app over the
 * onboarding scene (`fixtures/onboarding-e2e-scene.tsx`: an empty paired list, one fake machine that pairs by the fixed fake
 * code; no daemon, no network) is walked as a first-time person walks it, at a phone (390) and a desktop (1440), light and dark,
 * in the default look (Studio) and the two roundest looks (Gen Z, Neumorphism). On EVERY page it stops at, it asserts the
 * geometric rule of `round-safe.ts`: no content leaves the inner rounded rectangle of the box it sits in.
 *
 *   Connect -> Confirm -> every page of the setup flow (Next, or Later where Next waits for a choice) -> the end page.
 *
 * `FY_ROUND_SAFE_LOOKS=genz,studio` narrows the looks; `FY_ROUND_SAFE_SHOTS_DIR` keeps `<look>-<viewport>-<scheme>-<nn>-<page>.png`.
 * The pages it reached are asserted (at least the pairing pages and the first setup page) so a flow that stops early cannot pass silently.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { cells, describeRoundMisses, roundSafeMisses, settled, visualScene } from '../support/browser/index.ts';
import { MACHINE_A, pairLinkOf } from './fixtures/onboarding-e2e-daemon.ts';

setDefaultTimeout(280_000);

const onlyLooks = (process.env.FY_ROUND_SAFE_LOOKS ?? '').split(',').filter(Boolean);
const scene = visualScene({
  entry: new URL('./fixtures/onboarding-e2e-scene.tsx', import.meta.url).pathname,
  server: true,
  shots: 'ROUND_SAFE',
  context: { reducedMotion: 'reduce' },
});

const LOOKS = [
  // The sample takes the first phone-light and the first desktop-dark row: the two roundest looks lead, one each.
  { style: 'genz', palette: 'vaporwave' },
  { style: 'neumorphism', palette: 'afterglow' },
  { style: 'studio', palette: 'studio' },
].filter(look => onlyLooks.length === 0 || onlyLooks.includes(look.style));
const VIEWPORTS = [
  { name: '390', width: 390, height: 844 },
  { name: '1440', width: 1_440, height: 900 },
] as const;
const MATRIX = LOOKS.flatMap(look =>
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(scheme => ({
      ...viewport,
      look,
      scheme,
      name: `${look.style} ${viewport.name} ${scheme}`,
    })),
  ),
);
const ordered = [
  MATRIX.find(row => row.look === LOOKS[0] && row.width === 390 && row.scheme === 'light'),
  MATRIX.find(row => row.look === (LOOKS[1] ?? LOOKS[0]) && row.width === 1_440 && row.scheme === 'dark'),
  ...MATRIX,
].filter(
  (row, at, all): row is (typeof MATRIX)[number] =>
    row !== undefined && all.findIndex(other => other?.name === row.name) === at,
);

/** Where the person is, for a name: the flow's page key, the end page, or the onboarding screen. */
const whereOf = async (tab: Page): Promise<string> =>
  await tab.evaluate(() => {
    if (document.querySelector('[data-flow-end]') !== null) return 'end';
    const flow = document.querySelector('[data-flow-page]')?.getAttribute('data-flow-page');
    if (flow) return flow;
    return document.querySelector('[data-pairing-stage]')?.getAttribute('data-pairing-stage') ?? 'page';
  });

describe('first run is round-safe', () => {
  for (const cell of cells(ordered, { sample: ['look'] })) {
    it(`first run: ${cell.name}`, () =>
      scene.open(cell, async (tab, run) => {
        const { look, scheme } = cell;
        const viewport = { name: String(cell.width) };
        tab.setDefaultTimeout(60_000);
        const visited: string[] = [];
        const failures: string[] = [];
        let count = 0;
        /** The step bar's own count on the last flow page it was drawn on ("Step n of N"): what the flow says its length is. */
        let bar: { n: number; of: number } | undefined;
        const walkStarted = performance.now();
        const check = async (name: string): Promise<void> => {
          const arrived = performance.now();
          await settled(tab);
          const settledAt = performance.now();
          count += 1;
          const label = `${String(count).padStart(2, '0')}-${name}`;
          visited.push(name);
          const words = await tab.evaluate(() => document.querySelector('.fy-sp-progress__text')?.textContent ?? '');
          const counted = /Step (\d+) of (\d+)/u.exec(words);
          if (counted !== null) bar = { n: Number(counted[1]), of: Number(counted[2]) };
          await run.shot(tab, `${look.style}-${viewport.name}-${scheme}-${label}`, { fullPage: true });
          const judging = performance.now();
          const misses = await roundSafeMisses(tab);
          // FY_ROUND_SAFE_TRACE=1 says where a walk spends its seconds (the step before this page, settling, judging).
          if (process.env.FY_ROUND_SAFE_TRACE === '1')
            console.log(
              `TRACE ${cell.name} ${name}: at ${(arrived - walkStarted).toFixed(0)} ms, settled ${(settledAt - arrived).toFixed(0)} ms, judged ${(performance.now() - judging).toFixed(0)} ms (${String(misses.length)} misses)`,
            );
          if (misses.length > 0) failures.push(`${label}:\n${describeRoundMisses(misses)}`);
        };
        try {
          await run.goto(
            `/pair?theme=${look.palette}-${scheme}&style=${look.style}&palette=${look.palette}&mode=${scheme}`,
          );
          await tab.waitForSelector('[data-slot="nav"], [data-slot="bottom"], .fy-main');
          await tab.evaluate(() => {
            history.pushState(null, '', '/');
            dispatchEvent(new PopStateEvent('popstate'));
          });
          await tab.waitForSelector('[data-pairing-stage="browse"]');
          await check('connect');
          await tab.getByLabel('Pairing link').fill(pairLinkOf(MACHINE_A, run.origin));
          await tab.locator('[data-step-next]').click();
          await tab.locator('[data-pairing-stage="confirm"]').waitFor();
          await check('pair-confirm');
          await tab.locator('[data-pairing-stage="confirm"] [data-step-next]').click();
          await tab.waitForURL(/\/onboarding\/setup/u);
          // The setup flow: Next where it moves on, Later where Next waits for a choice, until the end page.
          let lastHere = '';
          let stalled = 0;
          for (let step = 0; step < 24; step += 1) {
            await tab
              .waitForFunction(
                () =>
                  document.querySelector('[data-flow-end]') !== null ||
                  document.querySelector('[data-flow-page][data-ready]') !== null,
                undefined,
                { timeout: 20_000 },
              )
              .catch(() => undefined);
            const here = await whereOf(tab);
            await check(here);
            if (here === 'end') break;
            stalled = here === lastHere ? stalled + 1 : 0;
            lastHere = here;
            if (stalled >= 2) break;
            if (here === 'onboarding.sign-in') {
              // The page refuses Next until every ticked tool is signed in: sign Claude in with the fake code, as the end-to-end walk does.
              await tab.locator('[data-sign-in-way="sign-in"]').click();
              await tab.locator('[data-claude-login-code] input').waitFor({ state: 'visible' });
              await tab.locator('[data-claude-login-code] input').fill('FAKE-CODE-0001');
              await check('onboarding.sign-in-link');
              await tab.getByRole('button', { name: 'Finish sign-in' }).click();
              await tab.locator('[data-choice="codex"]').click();
              await tab.locator('[data-sign-in-way="sign-in"]').click();
              await tab.locator('[data-choice="codex"] .fy-cl__pill[data-status="ready"]').waitFor({ timeout: 30_000 });
              await tab.locator('[data-flow-commit-error]').waitFor({ state: 'detached' });
              await tab.waitForFunction(() => document.querySelector('[data-step-next] .fy-spinner') === null);
            }
            const button = tab.locator('[data-step-next]:not([disabled])');
            const later = tab.locator('[data-step-later]:not([disabled])');
            if ((await button.count()) > 0) await button.first().click();
            else if ((await later.count()) > 0) await later.first().click();
            else break;
            await tab
              .waitForFunction(
                previous =>
                  document.querySelector('[data-flow-end]') !== null ||
                  document.querySelector('[data-flow-page]')?.getAttribute('data-flow-page') !== previous,
                here,
                { timeout: 15_000 },
              )
              .catch(() => undefined);
          }
          expect(visited.slice(0, 3), 'the pairing pages and the first setup page were reached').toEqual([
            'connect',
            'pair-confirm',
            'onboarding.agents',
          ]);
          // The length of the flow is the flow's own (its step bar: "Step n of N"), never a literal here: the walk must reach the
          // bar's last step and then the end page, whatever pages the setup holds today.
          expect(visited.at(-1), `the walk reached the end page (${visited.join(' > ')})`).toBe('end');
          expect(bar?.n, `the walk reached the step bar's last step (${bar?.n} of ${bar?.of})`).toBe(bar?.of);
          expect(bar?.of ?? 0, 'the setup flow has more than one step').toBeGreaterThan(1);
          expect(failures, `\n${failures.join('\n')}`).toEqual([]);
        } finally {
          console.log(`first run ${look.style} ${viewport.name} ${scheme}: ${visited.join(' > ')}`);
        }
      }));
  }
});
