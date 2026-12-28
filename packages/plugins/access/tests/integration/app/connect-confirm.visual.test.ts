/**
 * The CONNECT page, then the CONFIRM page, on a phone (390, light), in a real browser over the pairing scene
 * (`fixtures/pairing-scene.tsx`: the REAL `PairingScreen`, fake data, the fixed fake pairing code only).
 * Connect draws (Scan is the page's act on a phone), Confirm asks for no machine name, and neither throws or scrolls sideways.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium, pageSettled } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-connect-confirm-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/pairing-scene.tsx'],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body{height:100%;margin:0}</style></head><body class="bg-bg text-fg"><div id="root" data-scroller="" style="height:100vh;overflow:auto"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

it.concurrent('connect, then confirm: both draw, Confirm asks for no name, nothing throws or scrolls sideways', async () => {
  const context = await (await sharedChromium()).newContext({
    viewport: { width: 390, height: 800 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(String(error)));
  tab.on('console', message => {
    if (message.type() === 'error') problems.push(message.text());
  });
  const sideways = () =>
    tab.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
        document.body.scrollWidth - document.body.clientWidth,
      ),
    );
  try {
    const look = 'style=studio&palette=studio&mode=light&motion=reduced';
    // Connect: a phone that can scan opens its camera by itself; the page is the browse stage.
    await tab.goto(`${origin}/?arrival=cold&device=mobile&scan=camera&${look}`);
    await tab.waitForSelector('[data-pairing-stage="browse"]');
    expect(await sideways(), 'sideways overflow on Connect').toBeLessThanOrEqual(0);
    // Confirm: the pairing link's page. The host's name is used, so there is no field to fill.
    await tab.goto(`${origin}/?arrival=link&device=mobile&scan=camera&${look}`);
    await tab.waitForSelector('[data-pairing-stage="confirm"]');
    expect(await tab.locator('[data-pairing-stage] input:not([type="hidden"])').count(), 'Confirm has no field').toBe(
      0,
    );
    expect(await sideways(), 'sideways overflow on Confirm').toBeLessThanOrEqual(0);
    expect(problems).toEqual([]);
  } finally {
    await context.close();
  }
});

/** The fixed fake pairing link (the scene's code and fingerprint are made up; never a real one). */
const FAKE_LINK = `https://ferretry.example/pair#v1;url=http%3A%2F%2F127.0.0.1%3A40245;code=ABCD-EFGH;fp=fy_daemon_${'a'.repeat(43)}`;

it.concurrent('a second press on Continue does not press Connect: the warning stays on screen and nothing is sent (taps, clicks, Enter twice)', async () => {
  const origin = server?.url.origin ?? '';
  const look = 'style=studio&palette=studio&motion=reduced&mode=light';
  const cases: readonly {
    readonly w: number;
    readonly h: number;
    readonly mobile: boolean;
    readonly how: 'pointer' | 'enter';
    readonly gap: number;
  }[] = [
    { w: 390, h: 844, mobile: true, how: 'pointer', gap: 0 },
    { w: 390, h: 844, mobile: true, how: 'pointer', gap: 150 },
    { w: 390, h: 664, mobile: true, how: 'pointer', gap: 60 },
    { w: 1280, h: 800, mobile: false, how: 'pointer', gap: 0 },
    { w: 1280, h: 800, mobile: false, how: 'pointer', gap: 150 },
    { w: 1280, h: 800, mobile: false, how: 'enter', gap: 0 },
    { w: 390, h: 844, mobile: true, how: 'enter', gap: 60 },
  ];
  // Each case is its own context and page and shares nothing: all seven run at once, so the test takes the time of one, not seven.
  // ONE THING IS NOT OVERLAPPED: the pair of presses (press, gap, press). The settling time runs from the confirm page's paint, so a second
  // press that comes late because seven pages are busy would connect rightly and read as a red; one pair at a time keeps the gap a real
  // 0 / 60 / 150 ms. The loads and the waits (900 ms, 700 ms) still overlap.
  let pressing: Promise<unknown> = Promise.resolve();
  const alone = async <T>(run: () => Promise<T>): Promise<T> => {
    const turn = pressing.then(run, run);
    pressing = turn.catch(() => undefined);
    return await turn;
  };
  const results = await Promise.allSettled(
    cases.map(async ({ w, h, mobile, how, gap }) => {
      const context = await (await sharedChromium()).newContext({
        viewport: { width: w, height: h },
        hasTouch: mobile,
        isMobile: mobile,
        reducedMotion: 'reduce',
      });
      const tab = await context.newPage();
      const label = `${w}x${h} ${how} gap ${gap} ms`;
      try {
        await tab.goto(`${origin}/?arrival=cold&device=${mobile ? 'mobile' : 'desktop'}&${look}`);
        await tab.waitForSelector('[data-pairing-stage="browse"]');
        await tab.getByLabel('Pairing link').fill(FAKE_LINK);
        // The Connect page has been on screen long enough, so the first press is a real one.
        await tab.waitForTimeout(900);
        const box = await tab.locator('[data-step-next]').boundingBox();
        if (box === null) throw new Error(`${label}: no Continue button`);
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await alone(async () => {
          if (how === 'enter') {
            await tab.locator('[data-step-next]').focus();
            await tab.keyboard.press('Enter');
            await tab.waitForTimeout(gap);
            await tab.keyboard.press('Enter');
          } else if (mobile) {
            await tab.touchscreen.tap(x, y);
            await tab.waitForTimeout(gap);
            await tab.touchscreen.tap(x, y);
          } else {
            await tab.mouse.click(x, y);
            await tab.waitForTimeout(gap);
            await tab.mouse.click(x, y, { clickCount: 2 });
          }
        });
        await tab.waitForTimeout(700);
        expect(
          await tab.locator('[data-pairing-stage]').getAttribute('data-pairing-stage'),
          `${label}: still on the confirm page`,
        ).toBe('confirm');
        expect(
          await tab.getByText('Only connect if you just ran fy pair on your computer yourself.').isVisible(),
          `${label}: the warning is on screen`,
        ).toBe(true);
        const sent = await tab.evaluate(
          () => (window as unknown as { __pairScene: { sent: unknown[] } }).__pairScene.sent.length,
        );
        expect(sent, `${label}: nothing was sent`).toBe(0);
        // Never dead: after the settling time the same button connects.
        await pageSettled(tab);
        await tab.locator('[data-step-next]').click();
        await tab.waitForFunction(
          () => (window as unknown as { __pairScene: { sent: unknown[] } }).__pairScene.sent.length > 0,
          undefined,
          { timeout: 5000 },
        );
      } finally {
        await context.close();
      }
    }),
  );
  // Every case ends before any red is raised, so one failing case never closes the others' pages half way; each message keeps its case label.
  const failed = results.flatMap(result => (result.status === 'rejected' ? [String(result.reason)] : []));
  expect(failed, 'cases that failed').toEqual([]);
});
