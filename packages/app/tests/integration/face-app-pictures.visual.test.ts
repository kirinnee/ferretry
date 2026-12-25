/**
 * THROWAWAY (committed nowhere): pictures of the face layer at 390 and 1280, light and dark, over the REAL app, one fake machine
 * (`fixtures/mobile-scene.tsx`) and the REAL sealed frame. Everything on screen is made up.
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import type { Browser, Page } from 'playwright-core';
import { buildFaceFrame } from '../../scripts/build-face-shell.ts';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(240_000);

const dir = process.env.FACE_PICS_DIR ?? '/home/kirin/runs/face-pics';
let browser: Browser;
let origin = '';
let shell = '';
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });

const starter = async (name: string): Promise<string> =>
  readFile(new URL(`./face-starters/${name}.html`, import.meta.url).pathname, 'utf8');

beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
  await mkdir(dir, { recursive: true });
  shell = await buildFaceFrame();
}, 400_000);

const open = async (size: { width: number; height: number }, scheme: 'light' | 'dark', file: string) => {
  const phone = size.width < 640;
  const context = await browser.newContext({
    viewport: size,
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: phone,
    isMobile: phone,
    colorScheme: scheme,
  });
  await context.addInitScript(
    value => window.localStorage.setItem('fy.face.look.v1', value),
    JSON.stringify({ file, off: false }),
  );
  await context.route('**/fy-face.html', route => route.fulfill({ status: 200, contentType: 'text/html', body: shell }));
  const tab = await context.newPage();
  tab.setDefaultTimeout(30_000);
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(`pageerror ${error.message}`));
  tab.on('console', message => {
    if (message.type() === 'error') problems.push(`console ${message.text()}`);
  });
  await tab.goto(`${origin}/d/ws?crowd=12&theme=studio-${scheme}`);
  return { tab, problems, close: async () => await context.close() };
};

const shot = async (tab: Page, name: string): Promise<void> => {
  await tab.screenshot({ path: `${dir}/${name}.png` });
};

describe('face pictures', () => {
  for (const starterName of ['single', 'today', 'garden']) {
    for (const [label, size] of [
      ['390', { width: 390, height: 844 }],
      ['1280', { width: 1280, height: 800 }],
    ] as const) {
      for (const scheme of ['light', 'dark'] as const) {
        it(`${starterName} ${label} ${scheme}`, async () => {
          const file = await starter(starterName);
          const { tab, problems, close } = await open(size, scheme, file);
          const name = `${starterName}-${label}-${scheme}`;
          try {
            await tab.waitForSelector('.fy-face', { timeout: 60_000 });
            await settled(tab, { within: 30_000 }).catch(() => undefined);
            await tab.waitForTimeout(6_000);
            await shot(tab, `${name}-1-shown`);
            const chat = await tab.locator('.fy-face__chat').boundingBox();
            const layer = await tab.evaluate(() => ({
              layer: document.querySelector('.fy-face') !== null,
              frames: document.querySelectorAll('iframe').length,
              chatName: document.querySelector('.fy-face__name')?.textContent ?? null,
              corner: document.querySelector('.fy-face__corner-button')?.textContent ?? null,
            }));
            const corner = tab.locator('.fy-face__corner-button');
            await corner.click();
            await shot(tab, `${name}-2-corner-menu`);
            const menu = await tab.locator('.fy-face__menu').innerText().catch(() => '');
            await tab.keyboard.press('Escape');
            // A REAL window of the app (the Find bar, a dialog with aria-modal) opens from the corner menu: the face goes, the app shows.
            await corner.click();
            await tab.getByRole('menuitem', { name: 'Find' }).click();
            await tab.waitForSelector('[role="dialog"][aria-modal="true"]', { timeout: 10_000 }).catch(() => undefined);
            await tab.waitForTimeout(400);
            const cover = await tab.evaluate(() => document.querySelector('[data-fy-face-cover]') !== null);
            await shot(tab, `${name}-3-real-window-hides-face`);
            await tab.waitForTimeout(1_500);
            const coverAfter = await tab.evaluate(() => document.querySelector('[data-fy-face-cover]') !== null);
            // The look AWAY at a page of the app (Settings): only the round menu stands, nothing of the page is covered.
            await tab.keyboard.press('Escape');
            await tab.waitForTimeout(800);
            await tab.locator('.fy-face__corner-button').click().catch(() => undefined);
            await tab.getByRole('menuitem', { name: 'Settings' }).click().catch(() => undefined);
            await tab.waitForTimeout(2_500);
            await shot(tab, `${name}-4-away-at-settings`);
            await Bun.write(
              `${dir}/${name}.json`,
              JSON.stringify({ chat, layer, menu, cover, coverAfter, problems }, null, 2),
            );
            expect(layer.layer).toBe(true);
          } finally {
            await close();
          }
        });
      }
    }
  }
});

describe('the start after a freeze', () => {
  for (const [label, size] of [
    ['390', { width: 390, height: 844 }],
    ['1280', { width: 1280, height: 800 }],
  ] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      it(`did not end well ${label} ${scheme}`, async () => {
        const file = await starter('garden');
        const phone = size.width < 640;
        const context = await browser.newContext({
          viewport: size,
          deviceScaleFactor: phone ? 2 : 1,
          hasTouch: phone,
          isMobile: phone,
          colorScheme: scheme,
        });
        await context.addInitScript(
          ([look, mark]) => {
            window.localStorage.setItem('fy.face.look.v1', look as string);
            window.localStorage.setItem('fy.face.starting.v1', mark as string);
          },
          [JSON.stringify({ file, off: false }), String(Date.now() - 60_000)],
        );
        const tab = await context.newPage();
        tab.setDefaultTimeout(30_000);
        try {
          await tab.goto(`${origin}/d/ws?crowd=12&theme=studio-${scheme}`);
          await tab.waitForSelector('.fy-face__notice', { timeout: 60_000 });
          await tab.waitForTimeout(1_000);
          await shot(tab, `did-not-end-well-${label}-${scheme}`);
          const state = await tab.evaluate(() => ({
            line: document.querySelector('.fy-face__notice')?.textContent ?? null,
            layer: document.querySelector('.fy-face') !== null,
          }));
          await Bun.write(`${dir}/did-not-end-well-${label}-${scheme}.json`, JSON.stringify(state, null, 2));
          expect(state.layer).toBe(false);
        } finally {
          await context.close();
        }
      });
    }
  }
});

describe('control: the same chat in the normal app, no look', () => {
  for (const [label, size] of [
    ['390', { width: 390, height: 844 }],
    ['1280', { width: 1280, height: 800 }],
  ] as const) {
    it(`zoe normal ${label}`, async () => {
      const phone = size.width < 640;
      const context = await browser.newContext({ viewport: size, deviceScaleFactor: phone ? 2 : 1, hasTouch: phone, isMobile: phone, colorScheme: 'light' });
      const tab = await context.newPage();
      try {
        await tab.goto(`${origin}/d/ws/ferrets/zoe/chat?crowd=12&theme=studio-light`);
        await tab.waitForTimeout(6_000);
        await shot(tab, `control-zoe-normal-${label}`);
      } finally {
        await context.close();
      }
    });
  }
});
