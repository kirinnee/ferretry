import { afterAll, beforeAll, describe, it } from 'bun:test';
import { chromium, type Browser } from 'playwright-core';
import should from 'should';
import { OriginFence, type FenceSession } from '../../../daemon/worker/origin-fence.ts';

let browser: Browser;
let trap: ReturnType<typeof Bun.serve>;
let received = 0;
let offOrigin = '';

beforeAll(async () => {
  const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (chrome === null) throw new Error('this test needs real Chrome');
  browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  trap = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => {
      received += 1;
      return new Response('must never receive a password-window request');
    },
  });
  offOrigin = `http://127.0.0.1:${String(trap.port)}/outside`;
});
afterAll(async () => {
  await browser?.close();
  trap?.stop(true);
});

describe('password origin fence in real Chrome', () => {
  for (const journey of ['initial', 'redirect', 'redirect-chain', 'form'] as const)
    it(`blocks ${journey} before any off-origin request reaches the server`, async () => {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      try {
        await context.route('https://password.example/**', async route => {
          const path = new URL(route.request().url()).pathname;
          if (path === '/redirect' || path === '/hop')
            return await route.fulfill({ status: 302, headers: { location: offOrigin } });
          if (path === '/chain')
            return await route.fulfill({ status: 302, headers: { location: 'https://password.example/hop' } });
          await route.fulfill({
            contentType: 'text/html',
            body: `<form method="post" action="${offOrigin}"><input name="password" type="password"><button>Save</button></form>`,
          });
        });
        const page = await context.newPage();
        const fence = new OriginFence('https://password.example');
        await fence.install((await context.newCDPSession(page)) as unknown as FenceSession);
        const before = received;
        const url =
          journey === 'initial'
            ? offOrigin
            : `https://password.example/${journey === 'redirect-chain' ? 'chain' : journey}`;
        await page.goto(url, { timeout: 10_000 }).catch(() => undefined);
        if (journey === 'form') {
          fence.check();
          await page.locator('input').fill('throwaway-test-value');
          await page
            .locator('button')
            .click({ timeout: 10_000 })
            .catch(() => undefined);
        }
        should(() => fence.check()).throw();
        should(received).equal(before);
      } finally {
        await context.close();
      }
    }, 30_000);
});
