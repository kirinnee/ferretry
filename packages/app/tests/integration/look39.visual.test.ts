/** THROWAWAY (never merged): one picture of every page rounds 27 and 28 change, 390 and 1280, light and dark, over the made-up machine. */
import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const out = process.env.L39_SHOTS ?? '/tmp/l39';
let browser: Browser;
let origin = '';
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });
beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
  await mkdir(out, { recursive: true });
}, 400_000);
afterAll(() => undefined);

const CARDS = ['spec', 'closed', 'said', 'gh-while', 'item-got-it', 'item-choice', 'item-form', 'item-long', 'tonight'];
const PAGES: readonly { name: string; path: string; via?: 'push' }[] = [
  { name: 'ferrets', path: '/d/ws/ferrets?look=default&crowd=12' },
  { name: 'chat', path: '/d/ws/ferrets/zoe/chat?asks=0' },
  { name: 'chat-item-opens', path: '/d/ws/ferrets/zoe/chat', via: 'push' },
  { name: 'chat-answers', path: '/d/ws/ferrets/zoe/chat?asks=1&cards=tonight' },
  { name: 'inbox', path: '/d/ws/agenda' },
  { name: 'inbox-counts', path: '/d/ws/agenda?counts=three' },
  ...CARDS.map(kind => ({ name: `item-${kind}`, path: `/d/ws/agenda/zoe/A1?asks=1&cards=${kind}` })),
  { name: 'topic', path: '/d/ws/topic/A40' },
  { name: 'task', path: '/d/ws/task/F12' },
  { name: 'board', path: '/d/ws/board' },
  { name: 'projects', path: '/d/ws/projects' },
  { name: 'status', path: '/d/ws/status' },
  { name: 'insights', path: '/d/ws/insights' },
  { name: 'warden', path: '/d/ws/warden' },
  { name: 'settings', path: '/d/ws/settings' },
  { name: 'settings-plugins', path: '/d/ws/settings/plugin-host/plugins' },
  { name: 'settings-mcp-server', path: '/d/ws/settings/connector/connector' },
  { name: 'settings-runtimes', path: '/d/ws/settings/runtimes/runtimes' },
  { name: 'settings-agenda', path: '/d/ws/settings/agenda/agenda' },
  { name: 'settings-mcp', path: '/d/ws/settings/mcp/mcp' },
];
const ONLY = (process.env.L39_ONLY ?? '').split(',').filter(Boolean);
const LOOKS = [
  { width: 390, scheme: 'light' as const },
  { width: 390, scheme: 'dark' as const },
  { width: 1280, scheme: 'light' as const },
  { width: 1280, scheme: 'dark' as const },
];
describe('look 39', () => {
  for (const look of LOOKS)
    it(`${look.width} ${look.scheme}`, async () => {
      const phone = look.width < 600;
      const context = await browser.newContext({
        viewport: { width: look.width, height: phone ? 844 : 900 },
        deviceScaleFactor: phone ? 2 : 1,
        hasTouch: phone,
        isMobile: phone,
        colorScheme: look.scheme,
      });
      const tab = await context.newPage();
      tab.setDefaultTimeout(20_000);
      tab.setDefaultNavigationTimeout(45_000);
      for (const page of PAGES.filter(each => ONLY.length === 0 || ONLY.includes(each.name))) {
        try {
          if (page.via === 'push') {
            await tab.goto(`${origin}/d/ws?theme=studio-${look.scheme}`);
            await tab.waitForTimeout(2_500);
            await tab.evaluate(path => {
              window.history.pushState({}, '', path);
              window.dispatchEvent(new PopStateEvent('popstate'));
            }, page.path);
          } else {
            const joiner = page.path.includes('?') ? '&' : '?';
            await tab.goto(`${origin}${page.path}${joiner}theme=studio-${look.scheme}`);
          }
          await tab.waitForTimeout(3_500);
          await settled(tab, { within: 20_000 }).catch(() => undefined);
          await tab.screenshot({ path: join(out, `${look.width}-${look.scheme}-${page.name}.png`), fullPage: false });
          console.log(`L39 ${look.width}-${look.scheme}-${page.name} ok`);
        } catch (error) {
          console.log(`L39 ${look.width}-${look.scheme}-${page.name} FAILED ${String(error).slice(0, 120)}`);
        }
      }
      await context.close();
    });
});
