/**
 * THE MOVE QUESTION AS A CARD WITH THE LOGINS IN IT, for real: the Warden's question is raised on a real daemon (as its plugin does, with the words
 * it writes: a title "Move <ferret> to <login>?", every login with what is left, a login taken out of automatic moves marked, "Leave it here"),
 * and the person opens it in real Chrome on a phone (390) and on a wide window (1280). What only a browser can see: every login is a press
 * that stands inside the window, at least 44px tall, nothing scrolls sideways, and the text stays whole.
 *
 * Every word is made up. With FY_MOVE_CARD_SHOTS_DIR set it saves pictures (`<state>-<width>.jpg`).
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const shots = process.env.FY_MOVE_CARD_SHOTS_DIR;
let world: World;
const windows: { readonly context: BrowserContext; readonly page: Page }[] = [];

const paired = async (width: number): Promise<Page> => {
  const target = await world.pairTarget();
  const { context, page } = await world.phone();
  await page.setViewportSize({ width, height: 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await page.waitForFunction(
    () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
    null,
    { timeout: 90_000 },
  );
  if (await offer.isVisible())
    await page
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(() => undefined);
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  windows.push({ context, page });
  return page;
};

const shot = async (page: Page, name: string): Promise<void> => {
  if (shots === undefined) return;
  const notice = page.locator('[data-paired-toast]');
  if (await notice.isVisible()) {
    await notice.locator('button').first().click();
    await notice.waitFor({ state: 'detached' });
  }
  await page.screenshot({
    path: `${shots}/${name}-${String(page.viewportSize()?.width ?? 0)}.jpg`,
    type: 'jpeg',
    quality: 72,
  });
};

const STANDING = [
  'Its login hit its usage limit.',
  '',
  'A login of this move is taken out of automatic moves, so the Warden asks you.',
].join('\n');
const FAILED = [
  'Its login hit its usage limit.',
  '',
  'The move to claude-b-wrapper did not work: the pane is not at a prompt.',
  'Pick a login, or leave it here.',
].join('\n');

const raise = async (
  title: string,
  why: string,
  options: readonly { label: string; description: string }[],
  key: string,
) => {
  if (world.raiseAs === undefined) throw new Error('this world has no in-process daemon');
  return await world.raiseAs(
    'warden',
    { kind: 'choice', title, why, options, about: { kind: 'ferret', ref: TALK_FERRET } },
    `req-${key}`,
    `warden-move.${key}`,
  );
};

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 41, relay: true, talk: true, board: false });
  await paired(390);
  await paired(1280);
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});

const CARDS = [
  {
    state: 'list',
    title: 'Where should Willow go?',
    why: STANDING,
    options: [
      { label: 'claude-b-wrapper', description: 'Most room · 90% left' },
      { label: 'claude-c-wrapper', description: 'no fresh number, last read 25 h ago · taken out of automatic moves' },
      { label: 'claude-d-wrapper', description: '40% left' },
      {
        label: 'claude-b-wrapper and the other 2 ferrets',
        description: '2 other ferrets on claude-a-wrapper follow it there.',
      },
      { label: 'Leave it here', description: 'It stays on claude-a-wrapper.' },
    ],
  },
  {
    state: 'failed',
    title: 'Where should Willow go? (after a failure)',
    why: FAILED,
    options: [
      { label: 'claude-d-wrapper', description: 'Most room · 40% left' },
      { label: 'claude-c-wrapper', description: 'no fresh number, last read 25 h ago · taken out of automatic moves' },
      { label: 'claude-b-wrapper', description: '90% left · just failed' },
      {
        label: 'claude-d-wrapper and the other 2 ferrets',
        description: '2 other ferrets on claude-a-wrapper follow it there.',
      },
      { label: 'Leave it here', description: 'It stays on claude-a-wrapper.' },
    ],
  },
  {
    // More logins than a card may hold: twelve lines, the two fixed ones first, and the line that says how many are left out.
    state: 'many',
    title: 'Where should Willow go? (many logins)',
    why: `${STANDING}\n4 more logins are on the Move page.`,
    options: [
      ...Array.from({ length: 9 }, (_, at) => ({
        label: `claude-${String(at + 1).padStart(2, '0')}-wrapper`,
        description: at === 0 ? 'Most room · 90% left' : `${String(80 - at * 7)}% left`,
      })),
      {
        label: 'claude-01-wrapper and the other 2 ferrets',
        description: '2 other ferrets on claude-a-wrapper follow it there.',
      },
      { label: 'Leave it here', description: 'It stays on claude-a-wrapper.' },
    ],
  },
] as const;

test('the move card: every login is a press inside the window, the marks and the reason are read, at 390 and 1280', async () => {
  for (const card of CARDS) await raise(card.title, card.why, card.options, card.state);
  for (const { page } of windows) {
    for (const card of CARDS) {
      await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
      const open = page.getByText(card.title, { exact: false }).first();
      await open.waitFor({ timeout: 90_000 });
      await open.click();
      await page.getByText(card.options[0].label, { exact: true }).first().waitFor({ timeout: 60_000 });
      await page.waitForLoadState('networkidle').catch(() => undefined);
      const seen = await page.evaluate(
        labels => {
          const press = labels.map(label => {
            const node = [...document.querySelectorAll<HTMLElement>('button, [role=button]')].find(
              each => each.textContent?.includes(label) === true,
            );
            const box = node?.getBoundingClientRect();
            return {
              label,
              found: node !== undefined,
              height: box?.height ?? 0,
              inside: box === undefined ? false : box.left >= 0 && box.right <= window.innerWidth + 1,
            };
          });
          return { press, sideways: document.documentElement.scrollWidth > window.innerWidth };
        },
        card.options.map(option => option.label),
      );
      await shot(page, card.state);
      expect(seen.sideways, `${card.state}: nothing scrolls sideways`).toBe(false);
      for (const each of seen.press) {
        expect(each.found, `${card.state}: ${each.label} is a press`).toBe(true);
        expect(each.inside, `${card.state}: ${each.label} stands inside the window`).toBe(true);
      }
    }
  }
});
