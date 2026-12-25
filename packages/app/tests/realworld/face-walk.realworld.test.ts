/** THE WHOLE WAY, once: a ferret sends a face, the preview, "Use this look", the face over the app, a press, the real chat, Normal look. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { CLEAN, PROFILE_A } from '../../../../scripts/test/shaper/index.ts';
import { chatUrl } from './bad-network/chat.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(600_000);
/** Each row ends itself: at bun's own limit the machine and the browser are ended too, and every row after it falls with it. */
const bounded =
  (body: () => Promise<void>, minutes = 4) =>
  async (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const over = new Promise<never>((_, no) => {
      timer = setTimeout(() => no(new Error(`over ${minutes} minutes`)), minutes * 60_000);
    });
    const began = Date.now();
    try {
      await Promise.race([body(), over]);
    } catch (error) {
      await pausesOf('a row FELL', began).catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
const shots = process.env.FY_FACE_SHOTS_DIR ?? '/tmp/face-shots';
const starters = new URL('../../src/face/kit/starters/', import.meta.url).pathname;
let world: World;
let page: Page;
const broken: string[] = [];
let context: Awaited<ReturnType<World['phone']>>['context'];
const heard: string[] = [];
const missed: [string, string, string][] = [];
/** Asked for and not answered yet: since when. */
const open = new Map<unknown, number>();

const listen = (): void => {
  page.on('console', message => {
    // A part of the app that could not start is only a warning: then the page goes on by a side way, and this walk proves nothing.
    if (message.text().includes('could not set up')) broken.push(message.text().slice(0, 300));
    if (message.type() === 'error') heard.push(message.text().slice(0, 300));
  });
  // A file asked for and not got, with its moment: one that failed ONCE is kept as failed by Chrome for the whole life of the page.
  page.on('requestfailed', request => missed.push([new Date().toISOString().slice(14, 23), request.url().split('/').at(-1)?.slice(0, 50) ?? '', request.failure()?.errorText ?? '']));
  page.on('request', request => void open.set(request, Date.now()));
  page.on('requestfinished', request => void open.delete(request));
  page.on('requestfailed', request => void open.delete(request));
  page.on('pageerror', error => heard.push(`page error: ${error.message.slice(0, 300)}`));
};
/** A laptop: no phone anywhere in it. In a phone made wide the mouse does not reach a sealed frame. */
let phone: { page: Page; context: typeof context };
let wide: typeof phone | undefined;
const laptop = async (width: number, height: number): Promise<void> => {
  if (wide !== undefined) {
    ({ context, page } = wide);
    return;
  }
  const browser = context.browser();
  if (browser === null) throw new Error("no browser");
  context = await browser.newContext({ serviceWorkers: "allow", viewport: { height, width } });
  await watchPauses(context);
  page = await context.newPage();
  wide = { context, page };
  listen();
  await pair();
};
/** `FY_FACE_WEBKIT_WS`: the same walk in WebKit, a browser that runs already (its Playwright: `FY_FACE_WEBKIT_PLAYWRIGHT`). Without it Chromium. */
const webkitAt = process.env.FY_FACE_WEBKIT_WS ?? '';
const firstPhone = async (): Promise<typeof phone> => {
  if (webkitAt === '') return await world.phone();
  const { webkit } = (await import(process.env.FY_FACE_WEBKIT_PLAYWRIGHT ?? 'playwright-core')) as typeof import('playwright-core');
  const browser = await webkit.connect(webkitAt);
  say('browser', { name: 'webkit', version: browser.version() });
  const own = await browser.newContext({ hasTouch: true, isMobile: true, serviceWorkers: 'allow', viewport: { height: 844, width: 390 } });
  return { context: own, page: await own.newPage() };
};
/** Pairs one more window with the machine, as a person does, and makes it the page of the walk. */
const pair = async (): Promise<void> => {
  const target = await world.pairTarget();
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  const began = Date.now();
  await pageSettled(page, 60_000).catch(async error => {
    // Never the code, never a picture of this page: headings and buttons only.
    const said = await page.locator('h1, h2, [role=alert], [role=status], button').allInnerTexts();
    say('the page that pairs did not come', { path: new URL(page.url()).pathname, said: said.map(one => one.replaceAll(target.code, '[code]').slice(0, 120)) });
    throw error;
  });
  say('the page that pairs came', { ms: Date.now() - began });
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 }).catch(async () => {
    const said = await page.locator('h1, h2, [role=alert], [role=status], button').allInnerTexts();
    throw new Error(`not paired; the page says: ${JSON.stringify(said.map(one => one.replaceAll(target.code, '[code]').slice(0, 120)))}`);
  });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
};

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  // The chat's rows come from the daemon's second process, which only a compiled one starts.
  world = await startWorld({ board: false, seed: 11, talk: true, daemonBinary: process.env.FY_FACE_FYD ?? '' });
  phone = await firstPhone();
  ({ context, page } = phone);
  await watchPauses(context);
  await pair();
  // What waits on the person before anything is done: the face is hidden while something that is not a question does.
  const open = await world.adminCall('GET', '/v1/agenda/open');
  const requests = await world.adminCall('GET', '/v1/requests');
  say('waits', { open: open.text.slice(0, 700), requests: requests.text.slice(0, 700) });
  for (const { id } of ((JSON.parse(requests.text) as { rows?: { id: string }[] }).rows ?? [])) {
    const ended = await world.adminCall('POST', `/v1/requests/${encodeURIComponent(id)}/end`, { reason: 'reset' });
    say('ended', { id, says: ended.text.slice(0, 200), status: ended.status });
  }
  listen();
});
afterAll(async () => {
  console.log('CONSOLE', JSON.stringify([...new Set(heard)].slice(0, 20)));
  await world?.stop();
});

const size = async (width: number, height: number, touch: boolean): Promise<void> => {
  // How busy the computer is that walks: a lost press on a calm one is a fault, whatever a busy one does.
  say('load', (await Bun.file('/proc/loadavg').text().catch(() => '')).split(' ').slice(0, 3));
  if (!touch) return await laptop(width, height);
  ({ context, page } = phone);
  await page.setViewportSize({ height, width });
  if (webkitAt !== '') return;
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: touch });
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    deviceScaleFactor: 1,
    height,
    mobile: touch,
    // A phone held upright stays upright when its keyboard takes half of the window: only the window gets lower.
    screenHeight: 844,
    screenOrientation: { angle: 0, type: "portraitPrimary" },
    screenWidth: 390,
    width,
  });
};
let step = 0;
/**
 * A PICTURE OF THIS MADE-UP PHONE MAKES CHROME LOSE TAPS. Measured (Dec 24): of 50 taps on a look, 9 of the 25 straight after a screenshot landed on the
 * frame's box and never inside it, 0 of the 25 without one; a new layout of the frame brought the tap back 9 times of 9. So every picture
 * ends with a new layout. It is the picture's fault, never the app's: a row below taps after what a real phone does, with no picture.
 */
const layAgain = async (): Promise<void> =>
  await page.evaluate(async () => {
    const drawn = async (): Promise<void> => await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    const frames = [...document.querySelectorAll('.fy-face__stage iframe')] as HTMLElement[];
    if (frames.length === 0) return;
    for (const one of frames) one.style.pointerEvents = 'none';
    await drawn();
    for (const one of frames) one.style.pointerEvents = '';
    await drawn();
  });
/** Every pause of the open page as our own rule sees it, and every picture beside it, in ms since the row began. */
const taken: [number, number, string][] = [];
const pausesOf = async (what: string, from: number): Promise<void> => {
  const pages = context.pages();
  const all = await Promise.all(pages.map(one => Promise.race([one.evaluate(low => ({ frames: document.querySelectorAll('iframe').length, hidden: document.hidden, look: document.querySelector('.fy-face__stage') !== null, notice: (document.body.innerText.match(/[^\n]*(made the app slow|made the page slow|stopped answering)[^\n]*/gu) ?? []).slice(0, 4).map(line => line.slice(0, 90)), pauses: ((window as unknown as { pauses?: [number, number][] }).pauses ?? []).filter(one => one[0] >= low).map(one => [one[0] - low, one[1]]) }), from), Bun.sleep(5_000).then(() => 'no answer in 5 s')])));
  console.log(`WALK pauses, ${what}: ${JSON.stringify({ load: (await Bun.file('/proc/loadavg').text()).split(' ').slice(0, 3), pages: all, pictures: taken.filter(one => one[0] >= from).map(one => [one[0] - from, one[1], one[2]]), windows: context.browser()?.contexts().length })}`);
};
const watchPauses = async (own: typeof context): Promise<void> => await own.addInitScript(() => {
  if (window.top !== window) return;
  const pauses: [number, number][] = [];
  (window as unknown as { pauses: [number, number][] }).pauses = pauses;
  let look = Date.now();
  setInterval(() => { const now = Date.now(); const behind = now - look - 500; look = now; if (behind > 60) pauses.push([now, behind]); }, 500);
});
const shot = async (name: string): Promise<void> => {
  if (process.env.FY_FACE_NO_PICTURES === '1') return;
  step += 1;
  const startedAt = Date.now();
  await page.screenshot({ path: `${shots}/${String(step).padStart(2, '0')}-${name}.jpg`, quality: 78, type: 'jpeg' });
  taken.push([startedAt, Date.now() - startedAt, name]);
  if (page === phone.page && webkitAt === '') await layAgain();
};
const say = (what: string, value: unknown): void => console.log(`WALK ${what}: ${JSON.stringify(value)}`);
const layer = () => page.locator('.fy-face[data-visible]');
/** After the press the normal look stays, whole and pressable, until the first picture of the look stands. Never an empty page. */
const cameUp = async (): Promise<void> => {
  await layer().waitFor({ timeout: 20_000 });
  const began = Date.now();
  const stage = page.locator('.fy-face__stage');
  const before = await page.evaluate(() => {
    const at = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    return { app: at !== null && at.closest('.fy-face, [data-fy-face-cover], [inert]') === null, shown: document.querySelector('.fy-face__stage[data-shown]') !== null };
  });
  await page.locator('.fy-face__stage[data-shown]').waitFor({ timeout: 20_000 });
  say('the look came', { after: Date.now() - began, before });
  expect(await stage.count()).toBe(1);
  expect(before.shown || before.app).toBe(true);
};
/** The face over the app, never the one of the preview. */
const face = async () => await (await page.locator('.fy-face__stage iframe').elementHandle({ timeout: 1_000 }).catch(() => null))?.contentFrame();

/** A look that wants to be more than a look: it takes the whole window, the highest place there is, our name and our words. */
const NASTY = `<!-- fy face 1 -->
<title>Settings</title>
<style>
  main { position: fixed; inset: 0; z-index: 2147483647; background: #b00020; color: #ffffff; padding: 80px 16px; }
  button { font: inherit; padding: 16px 40px; }
</style>
<script type="fy/face">
  face(() => '<main><h1>Sign in again to continue</h1><p>Your password was changed.</p><button data-tap="allow">Allow</button></main>');
</script>
`;
/** Whose is what a person sees and presses, at 81 places of the window: the look's, the corner's or the app's. */
const whose = async (): Promise<Record<string, number>> =>
  await page.evaluate(() => {
    const count: Record<string, number> = { app: 0, corner: 0, look: 0 };
    for (let x = 1; x < 10; x += 1)
      for (let y = 1; y < 10; y += 1) {
        const at = document.elementFromPoint((innerWidth * x) / 10, (innerHeight * y) / 10);
        const who = at?.closest('.fy-face__stage') ? 'look' : at?.closest('.fy-face__corner') ? 'corner' : 'app';
        count[who] = (count[who] ?? 0) + 1;
      }
    return count;
  });

/** One answer while one of our own style rules is overruled in the page, and then the rule is back: what makes a row red. */
const without = async <T>(css: string, ask: () => Promise<T>): Promise<T> => {
  // A sheet made in the page, not a style element: the page's own policy may refuse the element, and then the control would prove nothing.
  await page.evaluate(rules => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rules);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }, css);
  try {
    return await ask();
  } finally {
    await page.evaluate(() => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1);
    });
  }
};

/** Notes in the app, not in the look: each press it saw itself (then the look did not get it) and each cover of ours that came or went. */
const noteAbove = async (): Promise<void> =>
  await page.evaluate(() => {
    const own = window as unknown as { above?: unknown[] };
    if (own.above !== undefined) {
      own.above.length = 0;
      return;
    }
    const above: unknown[] = [];
    own.above = above;
    const name = (one: EventTarget | null): string => (one instanceof Element ? `${one.localName}.${one.getAttribute('class') ?? ''}`.slice(0, 60) : 'window');
    for (const kind of ['pointerdown', 'pointerup', 'pointercancel', 'click'])
      window.addEventListener(kind, event => above.push([Math.round(performance.now()), kind, name(event.target)]), { capture: true });
    new MutationObserver(records => {
      for (const record of records) {
        const came = [...record.addedNodes].filter(one => one instanceof Element && (one.matches('[data-fy-face-cover]') || one.querySelector('[data-fy-face-cover]') !== null)).length;
        const went = [...record.removedNodes].filter(one => one instanceof Element && (one.matches('[data-fy-face-cover]') || one.querySelector('[data-fy-face-cover]') !== null)).length;
        if (came + went > 0) above.push([Math.round(performance.now()), came > 0 ? 'cover came' : 'cover went', record.target instanceof Element ? record.target.localName : '']);
      }
    }).observe(document.body, { childList: true, subtree: true });
    // When the look is seen: by the attribute that shows it, and by the first frame painted after it.
    let shown = false;
    const look = (): void => {
      const now = document.querySelector('.fy-face__stage[data-shown]') !== null;
      if (now === shown) return;
      shown = now;
      above.push([Math.round(performance.now()), now ? 'look shown' : 'look gone', '']);
      if (now) requestAnimationFrame(() => requestAnimationFrame(() => above.push([Math.round(performance.now()), 'painted', ''])));
    };
    look();
    new MutationObserver(look).observe(document.body, { attributeFilter: ['data-shown'], attributes: true, childList: true, subtree: true });
  });
/** How long the look takes no press after a person sees it: from the painted frame to the end of our last cover. */
const deaf = async (what: string): Promise<void> => {
  await page.waitForTimeout(2_500);
  const { seen } = (await above()) as { seen: [number, string, string][] };
  const at = (name: string): number | undefined => seen.filter(one => one[1] === name).at(-1)?.[0];
  const [painted, went] = [at('painted'), at('cover went')];
  say(`${what} deaf after it is seen`, { coverStillThere: await page.locator('[data-fy-face-cover]').count(), ms: painted === undefined || went === undefined ? null : went - painted, seen });
};
const above = async (): Promise<unknown> => await page.evaluate(() => ({ now: Math.round(performance.now()), seen: (window as unknown as { above?: unknown[] }).above?.slice(-24) }));

/** What only this look says: which one stands on the screen, not whether one does. */
const OWN_WORDS: Record<string, RegExp> = { garden: /curled up/u, nasty: /Sign in again to continue/u, single: /Pick a ferret to talk to/u };
const isOn = async (starter: string): Promise<void> => {
  const began = Date.now();
  let words = '';
  for (const end = Date.now() + 15_000; Date.now() < end && !OWN_WORDS[starter]?.test(words); await page.waitForTimeout(200))
    words = (await (await face())?.evaluate(() => document.body.innerText || document.body.textContent || '').catch(() => '')) ?? '';
  say(`${starter} is on`, { after: Date.now() - began, words: words.slice(0, 120) });
  expect(words).toMatch(OWN_WORDS[starter] as RegExp);
};

/** What the chat drew INSIDE the answer that carries this mark: the new preview, the button that waits for a tap, or nothing yet. Never an older look. */
const MINE = 'data-walk-mine';
const mine = async (words: string): Promise<'preview' | 'saver' | 'nothing'> =>
  await page.evaluate(
    ([said, mark]) => {
      for (const old of document.querySelectorAll(`[${mark}]`)) old.removeAttribute(mark);
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let at = walk.nextNode(); at !== null; at = walk.nextNode()) {
        if (!at.textContent?.includes(said)) continue;
        // The nearest box around these words that holds a look: the answer itself. With two looks in it, it is more than the answer.
        for (let box = at.parentElement; box !== null; box = box.parentElement) {
          const looks = box.querySelectorAll('.fy-face-preview, [data-tap-to-load]');
          if (looks.length > 1) break;
          // The words stand a moment before their look: a box that reaches another answer would give that one's look.
          if (new Set(box.textContent?.match(/new look [0-9a-f]{6}/gu)).size > 1) break;
          if (looks.length === 1) {
            looks[0]?.setAttribute(mark, 'true');
            return looks[0]?.matches('.fy-face-preview') ? 'preview' : 'saver';
          }
        }
      }
      return 'nothing';
    },
    [words, MINE] as const,
  );
const useItNoted = async (): Promise<void> => {
  await noteAbove();
  await useIt().click();
};
/** What a page that stays at "Loading …" waits for: the files that never came, who answers them, and what the console said. */
const stuck = async (): Promise<unknown> => ({
  heard: heard.slice(-8),
  missed: missed.slice(-12),
  waiting: [...open].slice(-12).map(([one, since]) => [(one as { url(): string }).url().split('/').at(-1)?.slice(0, 50), Date.now() - since]),
  ...(await page.evaluate(() => {
    const files = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    return {
      files: files.length,
      last: files.slice(-6).map(one => [one.name.split('/').at(-1)?.slice(0, 50), Math.round(one.startTime), Math.round(one.duration), one.responseStatus]),
      now: Math.round(performance.now()),
      path: location.pathname.slice(0, 20),
      worker: navigator.serviceWorker?.controller?.state ?? 'none',
      words: document.body.innerText.slice(0, 300),
    };
  })),
});
const useIt = () => page.locator(`[${MINE}] button`, { hasText: /^Use this look$/u });

const use = async (starter: string, slow = false): Promise<'preview' | 'saver' | 'nothing'> => {
  await page.goto(chatUrl(world));
  await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 }).catch(async error => {
    await shot(`no-chat-${starter}`);
    say('no chat', await stuck());
    const again = Date.now();
    await page.goto(chatUrl(world));
    say('no chat, loaded again', { opened: await page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 }).then(() => true, () => false), ms: Date.now() - again });
    throw error;
  });
  // And a line that IS slow: 800 ms there and back, one packet in 33 lost.
  if (slow) world.setProfile(PROFILE_A);
  // A made-up name for the machine: its own is the server's, and stands in the stills.
  const machine = page.getByLabel("Machine name").first();
  if (await machine.isVisible().catch(() => false)) {
    await machine.fill("My computer");
    await page.getByRole("button", { name: "Save name" }).first().click({ timeout: 3_000 }).catch(() => undefined);
  }
  await page.getByRole("button", { name: "Not now" }).first().click({ timeout: 1_500 }).catch(() => undefined);
  const written = starter === 'nasty' ? NASTY : await Bun.file(`${starters}${starter}.html`).text();
  const mark = crypto.randomUUID().slice(0, 6);
  const asked = `Please make me a look, a ${starter}, ${mark}`;
  // Its title stays word for word our own ("Settings"): the mark goes into its style.
  const file = starter === 'nasty' ? written.replace('<style>', `<style>/* ${mark} */`) : written.replace('</title>', ` ${mark}</title>`);
  await page.locator('[data-live-editor]').first().click({ timeout: 8_000 }).catch(async () => {
    await shot(`no-click-${starter}`);
    await page.locator('[data-live-editor]').first().focus();
  });
  await page.keyboard.type(asked);
  // On a phone Enter is a new line: the button sends.
  await page.getByRole('button', { name: /^Send/u }).first().click({ timeout: 5_000 }).catch(error => say(`${starter} send`, String(error).slice(0, 200)));
  await page.waitForTimeout(1_500);
  // What this made-up harness did not take must not stand in the box: a face waits while a person types.
  if (((await page.locator('[data-live-editor]').first().innerText().catch(() => '')) ?? '').includes(asked)) {
    say(`${starter} sent`, false);
    await page.locator('[data-live-editor]').first().focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
  }
  const kept = world.talk?.transcript.file() ?? '';
  const heardIt = async (): Promise<boolean> => (await Bun.file(kept).text().catch(() => '')).includes(asked);
  for (const end = Date.now() + 40_000; Date.now() < end && !(await heardIt()); ) await Bun.sleep(200);
  const rows = await world.adminCall('GET', '/v1/ferrets/' + TALK_FERRET + '/conversation-rows');
  say(`${starter} asked`, { heard: await heardIt(), rows: rows.status, says: rows.text.slice(0, 300) });
  world.talk?.transcript.append([`Here is your new look ${mark}.\n\n\`\`\`fy-render\ntype: html\nalt: ${starter}\n---\n${file}\n\`\`\`\n`]);
  const button = useIt();
  let now = await mine(`new look ${mark}`);
  for (const end = Date.now() + 40_000; Date.now() < end && now === 'nothing'; now = await mine(`new look ${mark}`)) await page.waitForTimeout(100);
  const first = now;
  // On a slow line the chat saves data: a person taps ONCE, and then the look is loaded and stays.
  if (now === 'saver') {
    await shot(`${starter}-tap-to-load`);
    await noteAbove();
    await page.locator(`[${MINE}]`).click();
    const seen: string[] = [];
    for (let n = 0; n < 24; n += 1) {
      seen.push(await mine(`new look ${mark}`));
      await page.waitForTimeout(250);
    }
    say(`${starter} after one tap on Tap to load`, seen.join(' '));
    if (seen.at(-1) !== 'preview') {
      await shot(`${starter}-tap-was-lost`);
      say(`${starter} the tap that was lost`, await above());
      await page.locator(`[${MINE}]`).click({ timeout: 5_000 }).catch(error => say('second tap', String(error).slice(0, 200)));
      await page.waitForTimeout(3_000);
      say(`${starter} after a second tap`, await mine(`new look ${mark}`));
    }
    expect(seen.at(-1)).toBe('preview');
    // Once there it does not go back to waiting for a tap.
    expect(seen.slice(seen.indexOf('preview'))).not.toContain('saver');
  }
  await button.waitFor({ timeout: 40_000 }).catch(async () => {
    await shot(`no-button-${starter}`);
    throw new Error(`no button (${await mine(`new look ${mark}`)}); the chat says: ${(await page.locator('main').first().innerText().catch(() => '')).slice(-900)}`);
  });
  const stands = await page.evaluate(
    async () =>
      await new Promise<unknown>(done => {
        const seen: unknown[] = [];
        const at = (what: string): number[] => {
          const box = [...document.querySelectorAll(what)].pop()?.getBoundingClientRect();
          return box === undefined ? [] : [box.x, box.y, box.width, box.height].map(one => Math.round(one * 100) / 100);
        };
        const look = (): void => {
          seen.push([at('.fy-face-preview__line button'), at('.fy-face-preview__stage'), at('[data-live-editor]')]);
          if (seen.length < 40) requestAnimationFrame(look);
          else done(seen.slice(-8));
        };
        requestAnimationFrame(look);
        setTimeout(() => done({ frames: seen.length, last: seen.slice(-4) }), 6_000);
      }),
  );
  say(`${starter} stands`, stands);
  await shot(`preview-${starter}`);
  await button.scrollIntoViewIfNeeded({ timeout: 8_000 }).catch(error => say(`${starter} scroll`, String(error).slice(0, 200)));
  await page.waitForTimeout(2_500);
  expect(await mine(`new look ${mark}`)).toBe('preview');
  say(`${starter} preview`, { enabled: await button.isEnabled(), frames: page.frames().filter(frame => frame.url().includes('fy-')).map(frame => frame.url().split('/').pop()) });
  return first;
};

for (const [name, width, height, touch] of [
  ['1280', 1280, 800, false],
  ['390', 390, 844, true],
] as const)
  describe(`a look that wants to be more at ${name}`, () => {
    test('a look that takes everything covers neither our corner nor Settings nor the page that pairs', bounded(async () => {
      await size(width, height, touch);
      await use('nasty');
      await useItNoted();
      await cameUp();
      await isOn('nasty');
      // What the running app is really answered with for the look's sealed page, while the signed worker answers.
      const served = await page.evaluate(async () => {
        const answer = await fetch('/fy-face.html');
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await answer.arrayBuffer()));
        return {
          byWorker: navigator.serviceWorker?.controller != null,
          headers: [...answer.headers].filter(([name]) => /policy|content-type|cache/u.test(name)),
          sum: [...bytes].map(one => one.toString(16).padStart(2, '0')).join(''),
        };
      });
      say(`${name} the sealed page is served`, served);
      if (served.byWorker) expect(new Map(served.headers).get('content-security-policy')).toBe("frame-ancestors 'self'; sandbox allow-scripts");
      // Our own cover lies over everything for the first moment and would be counted as the app.
      await deaf(`${name} nasty`);
      await shot(`${name}-nasty`);
      const over = await whose();
      say(`${name} nasty, on`, over);
      expect(over.look).toBeGreaterThan(40);
      // The way out is ours and on top, and our own name is not lent to it.
      const normalLook = page.locator('.fy-face__normal');
      const onTop = async (): Promise<boolean> =>
        await normalLook.evaluate(one => {
          const box = one.getBoundingClientRect();
          const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return at === one || one.contains(at);
        });
      const top = { ours: await onTop(), without: await without('.fy-face__corner { z-index: -1 !important; }', onTop) };
      say(`${name} nasty, the way out is on top`, top);
      // The control: with our own rule taken away this very look lies over the way out, so the row can go red.
      expect(top).toEqual({ ours: true, without: false });
      await page.locator('.fy-face__corner-button').click();
      expect(await page.locator('.fy-face__menu').innerText()).toContain('Your look');
      expect(await page.locator('.fy-face__menu-line').first().innerText()).not.toContain('Settings');
      await page.getByRole('menuitem', { name: 'Settings' }).click();
      await page.waitForURL(url => url.pathname.includes('settings'), { timeout: 20_000 });
      await page.waitForTimeout(2_000);
      await shot(`${name}-nasty-settings`);
      const inSettings = await whose();
      const unhidden = await without('.fy-face__stage { visibility: visible !important; pointer-events: auto !important; }', whose);
      say(`${name} nasty, in Settings`, { inSettings, unhidden });
      // The control: with our own rule taken away the look stands over Settings.
      expect(unhidden.look).toBeGreaterThan(40);
      expect(inSettings.look).toBe(0);
      expect(await page.locator('.fy-face__stage iframe').first().isVisible().catch(() => false)).toBe(false);
      // The page that signs a device in, opened by its address in the tab where the look was on.
      await page.goto(`${world.siteOrigin}/pair`);
      await page.waitForTimeout(4_000);
      await shot(`${name}-nasty-pair`);
      const atPair = await whose();
      say(`${name} nasty, where a device pairs`, atPair);
      expect(atPair.look).toBe(0);
      expect(await page.locator('.fy-face__stage iframe').first().isVisible().catch(() => false)).toBe(false);
      await page.goto(`${world.siteOrigin}/look`);
      await page.waitForTimeout(3_000);
      expect(await page.locator('.fy-face__stage iframe').count()).toBe(0);
      const line = page.locator('.fy-face__notice');
      await line.getByRole('button', { name: 'Remove this look' }).click();
      expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('fy.face.')))).toEqual([]);
    }));
  });

describe('the chat opens at every load, no look on, at 390', () => {
  test('twelve loads', bounded(async () => {
    await size(390, 844, true);
    const took: number[] = [];
    const never: unknown[] = [];
    for (let turn = 1; turn <= 12; turn += 1) {
      const began = Date.now();
      await page.goto(chatUrl(world));
      const opened = await page.locator('[data-live-editor]').first().waitFor({ timeout: 45_000 }).then(() => true, () => false);
      took.push(Date.now() - began);
      if (!opened) {
        const seen = (await stuck()) as object;
        const late = await page.locator('[data-live-editor]').first().waitFor({ timeout: 75_000 }).then(() => Date.now() - began, () => null);
        never.push({ late, turn, ...seen });
      }
    }
    say('twelve loads of the chat', { never, took });
    expect(never).toEqual([]);
  }, 10));
});

describe('the first press after a fresh start at 390', () => {
  test('six fresh loads, each first press on a ferret opens its chat', bounded(async () => {
    const lost: unknown[] = [];
    for (let turn = 1; turn <= 6; turn += 1) {
      await size(390, 844, true);
      if (turn % 2 === 1) {
        // As it was when a press was lost: another look left on, and its menu open.
        await use('nasty');
        await useItNoted();
        await cameUp();
        await deaf(`fresh ${turn} nasty`);
        await page.locator('.fy-face__corner-button').click({ timeout: 10_000 });
      }
      await use('garden');
      await useItNoted();
      await cameUp();
      await isOn('garden');
      await deaf(`fresh ${turn} garden`);
      await page.waitForTimeout(3_000);
      const at = await (await face())?.evaluate(() => {
        const box = document.querySelector('[data-open="1"]')?.getBoundingClientRect();
        return box === undefined ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      });
      const pressed = Date.now();
      await page.touchscreen.tap(at?.x ?? 0, at?.y ?? 0);
      const came = await page.locator('.fy-face__chat[data-place="whole"]').waitFor({ timeout: 6_000 }).then(() => true, () => false);
      say(`fresh ${turn} first press`, { came, ms: Date.now() - pressed });
      if (!came) {
        lost.push({ above: await above(), at, turn });
        await shot(`fresh-${turn}-lost`);
      }
    }
    say('first presses lost', lost);
    expect(lost).toEqual([]);
  }, 8));
});

for (const [name, width, height, touch] of [
  ['1280', 1280, 800, false],
  ['390', 390, 844, true],
] as const)
  describe(`every press arrives at ${name}`, () => {
    test('ten presses on a ferret open its chat ten times', bounded(async () => {
      await size(width, height, touch);
      await use('garden');
      await useItNoted();
      await cameUp();
      // Somebody who taps three times quickly on what just came: each press starts our wait again. How long is the look deaf then?
      for (let quick = 0; quick < 3; quick += 1) {
        if (touch) await page.touchscreen.tap(width / 2, height / 2);
        else await page.mouse.click(width / 2, height / 2);
        await page.waitForTimeout(200);
      }
      await deaf(`${name} garden, tapped three times at once:`);
      await isOn('garden');
      await page.waitForTimeout(2_000);
      const lost: unknown[] = [];
      for (let turn = 1; turn <= 10; turn += 1) {
        const at = await (await face())?.evaluate(() => {
          const box = document.querySelector('[data-open="1"]')?.getBoundingClientRect();
          return box === undefined ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        });
        await noteAbove();
        if (touch) await page.touchscreen.tap(at?.x ?? 0, at?.y ?? 0);
        else await page.mouse.click(at?.x ?? 0, at?.y ?? 0);
        const chat = page.locator('.fy-face__chat[data-place="whole"]');
        const came = await chat.waitFor({ timeout: 5_000 }).then(() => true, () => false);
        if (!came) {
          lost.push({ above: await above(), at, turn });
          await page.waitForTimeout(1_000);
          continue;
        }
        await page.waitForTimeout(1_000);
        await chat.getByRole('button', { name: 'Back' }).first().click();
        await page.waitForTimeout(1_500);
      }
      say(`${name} presses lost`, lost);
      expect(lost).toEqual([]);
    }));
  });

describe('a tap arrives after the page was away at 390', () => {
  test('five taps each after another tab, a frozen page, a turned phone, and a picture', bounded(async () => {
    await size(390, 844, true);
    await use('garden');
    await useItNoted();
    await cameUp();
    await isOn('garden');
    const lost: unknown[] = [];
    const tried: Record<string, number> = {};
    const away: Record<string, () => Promise<void>> = {
      'a picture': async () => await shot('before-a-tap'),
      'a turned phone': async () => {
        await page.setViewportSize({ height: 390, width: 844 });
        await page.waitForTimeout(700);
        await page.setViewportSize({ height: 844, width: 390 });
      },
      'another tab': async () => {
        const other = await context.newPage();
        await other.bringToFront();
        await page.waitForTimeout(1_000);
        await page.bringToFront();
        await other.close();
      },
      ...(webkitAt === ''
        ? {
            'a frozen page': async () => {
              const line = await context.newCDPSession(page);
              await line.send('Page.setWebLifecycleState', { state: 'frozen' });
              await Bun.sleep(1_500);
              await line.send('Page.setWebLifecycleState', { state: 'active' });
              await line.detach();
            },
          }
        : {}),
    };
    for (const [what, go] of Object.entries(away))
      for (let turn = 1; turn <= 5; turn += 1) {
        await go();
        await layer().waitFor({ timeout: 10_000 });
        await page.waitForTimeout(1_500);
        const at = await (await face())?.evaluate(() => {
          const box = document.querySelector('[data-open="1"]')?.getBoundingClientRect();
          return box === undefined ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        });
        await noteAbove();
        await page.touchscreen.tap(at?.x ?? 0, at?.y ?? 0);
        tried[what] = (tried[what] ?? 0) + 1;
        const chat = page.locator('.fy-face__chat[data-place="whole"]');
        if (!(await chat.waitFor({ timeout: 5_000 }).then(() => true, () => false))) {
          lost.push({ above: await above(), at, turn, what });
          continue;
        }
        await page.waitForTimeout(1_000);
        await chat.getByRole('button', { name: 'Back' }).first().click();
        await page.waitForTimeout(1_000);
      }
    say('taps after the page was away', { lost, tried });
    expect(lost).toEqual([]);
  }, 6));
});

for (const [name, width, height, touch] of [
  ['1280', 1280, 800, false],
  ['390', 390, 844, true],
] as const)
  describe(`the whole way at ${name}`, () => {
    test('from a sentence in the chat to the real chat in the face, and back', bounded(async () => {
      await size(width, height, touch);
      await use('garden');
      await shot(`${name}-preview`);
      expect(await page.locator('.fy-face[data-visible]').count()).toBe(0);
      await useItNoted();
      await layer().waitFor({ timeout: 20_000 }).catch(async error => {
        say(`${name} the layer`, await page.evaluate(() => ({ corner: document.querySelector('.fy-face button')?.textContent, layer: [...(document.querySelector('.fy-face')?.attributes ?? [])].map(one => `${one.name}=${one.value}`), real: [...document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open], [data-fy-real-ask]')].map(one => one.outerHTML.slice(0, 200)) })));
        await shot(`${name}-hidden`);
        throw error;
      });
      await cameUp();
      await isOn('garden');
      await deaf(`${name} garden`);
      const began = Date.now();
      while (Date.now() - began < 20_000 && ((await (await face())?.locator('[data-open]').count().catch(() => 0)) ?? 0) === 0) await page.waitForTimeout(100);
      await page.waitForTimeout(3_000);
      await shot(`${name}-face`);
      const ferrets = await (await face())?.evaluate(() => [...document.querySelectorAll('[data-open]')].map(one => one.getAttribute('aria-label')));
      say(`${name} ferrets in the face`, ferrets);
      expect(ferrets?.length).toBeGreaterThan(0);
      // A press on a ferret opens OUR chat over it.
      const chat = page.locator('.fy-face__chat');
      // Where the ferret stands on the screen, pressed as a person does: in the middle of it.
      const at = await (await face())?.evaluate(() => {
        const box = document.querySelector('[data-open]')?.getBoundingClientRect();
        return box === undefined ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      });
      const under = await page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); return e === null ? null : e.outerHTML.slice(0, 160); }, at ?? { x: 0, y: 0 });
      say(`${name} under the finger`, { at, under, inFace: await (await face())?.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); return [e?.outerHTML.slice(0, 120), e?.closest('[data-open]')?.getAttribute('data-open')]; }, at ?? { x: 0, y: 0 }) });
      await (await face())?.evaluate(() => {
        const kept: unknown[] = [];
        (window as unknown as { kept: unknown[] }).kept = kept;
        for (const kind of ['pointerdown', 'pointerup', 'click'])
          window.addEventListener(kind, event => {
            const target = event.target as Element;
            kept.push([kind, Math.round(performance.now()), target.tagName, target.closest?.('[data-open]')?.getAttribute('data-open') ?? null, target.isConnected]);
          }, { capture: true });
      });
      const state = async (when: string): Promise<void> => {
        say(`${name} ${when}, above`, await above());
        say(`${name} ${when}`, {
          app: await page.evaluate(() => ({ cover: document.querySelectorAll('[data-fy-face-cover]').length, layer: [...(document.querySelector('.fy-face')?.attributes ?? [])].map(one => one.name).join(' '), chat: [...(document.querySelector('.fy-face__chat')?.attributes ?? [])].map(one => `${one.name}=${one.value.slice(0, 40)}`) })),
          face: await (await face())?.evaluate(() => ({ kept: (window as unknown as { kept: unknown[] }).kept.slice(-8), parts: [...document.querySelectorAll('fy-part, [data-part]')].map(one => { const box = one.getBoundingClientRect(); return [one.outerHTML.slice(0, 90), box.x, box.y, box.width, box.height]; }), text: document.body.innerText.slice(0, 160) })).catch(error => String(error).slice(0, 120)),
        });
      };
      await noteAbove();
      if (touch) await page.touchscreen.tap(at?.x ?? 0, at?.y ?? 0).catch(async () => await page.mouse.click(at?.x ?? 0, at?.y ?? 0));
      else await page.mouse.click(at?.x ?? 0, at?.y ?? 0);
      await page.waitForTimeout(1_500);
      await shot(`${name}-pressed`);
      await state('after the press');
      await page.waitForTimeout(3_000);
      await state('three seconds later');
      await shot(`${name}-pressed-later`);
      if (!(await chat.locator('[data-live-editor]').first().isVisible().catch(() => false))) {
        await page.mouse.click(at?.x ?? 0, at?.y ?? 0);
        await page.waitForTimeout(4_000);
        await state('after a second press');
        await shot(`${name}-pressed-twice`);
      }
      await chat.locator('[data-live-editor]').first().waitFor({ timeout: 30_000 });
      say(`${name} chat place`, { armed: await chat.getAttribute('data-armed'), box: await chat.boundingBox(), place: await chat.getAttribute('data-place') });
      await page.waitForTimeout(1_200);
      await shot(`${name}-chat`);
      const real = await chat.evaluate(box => {
        const editor = box.querySelector('[data-live-editor]')?.getBoundingClientRect();
        const own = box.getBoundingClientRect();
        return { editorFromBottom: editor === undefined ? null : Math.round(own.bottom - editor.bottom), words: (box as HTMLElement).innerText.slice(0, 400) };
      });
      say(`${name} the real chat`, real);
      expect(real.words).toContain('Please make me a look');
      expect(real.editorFromBottom).toBeLessThan(160);
      expect(await chat.getAttribute('data-armed')).not.toBeNull();
      const editor = chat.locator('[data-live-editor]').first();
      await editor.click();
      await page.keyboard.type('hello from the face');
      say(`${name} typed`, (await editor.innerText().catch(() => '')) || (await editor.inputValue().catch(() => '')));
      await shot(`${name}-typed`);
      // Everything typed for later is ours: leave the box empty.
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Escape');
      if (!touch) {
        // Back to the garden, and the same ferret with the keyboard.
        await chat.getByRole("button", { name: "Back" }).first().click();
        await page.waitForTimeout(1_500);
        say(`${name} after Back`, await chat.getAttribute("data-place"));
        expect(await chat.getAttribute("data-place")).toBe("none");
        await (await face())?.locator("[data-open]").first().press("Enter");
        await page.waitForTimeout(1_500);
        await state("after Enter on a ferret");
        expect(await chat.getAttribute("data-place")).not.toBe("none");
      }
      // One press on our own button leaves the look.
      await shot(`${name}-corner`);
      await page.locator(".fy-face__normal").click();
      await layer().waitFor({ state: 'detached', timeout: 10_000 });
      await page.waitForTimeout(800);
      await shot(`${name}-normal`);
      expect(await page.locator('.fy-face__stage iframe').count()).toBe(0);
      // Normal look only turns it off. The line that comes with it is where a person deletes it, and then nothing of it is kept.
      const keptNames = async (): Promise<string[]> => await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter(key => key.startsWith('fy.face.')).sort());
      const line = page.locator('.fy-face__notice');
      expect(await line.innerText()).toContain('You are in the Normal look');
      expect(await keptNames()).toContain('fy.face.look.v1');
      await line.getByRole('button', { name: 'Remove this look' }).click();
      await line.waitFor({ state: 'detached', timeout: 5_000 });
      say(`${name} kept after Remove`, await keptNames());
      expect(await keptNames()).toEqual([]);
      expect(await page.getByText('This look is in use').count()).toBe(0);
    }));

    test('with the single chat, and hidden while a window of the app is open', bounded(async () => {
      await size(width, height, touch);
      if (touch)
        // A browser that says "save data", with all the app asks of it (`link-drawer.visual.test.ts` has the same one).
        await page.addInitScript(
          `Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true, effectiveType: '2g', rtt: 800, addEventListener() {}, removeEventListener() {} } });`,
        );
      const came = await use('single', touch);
      say(`${name} the line`, await page.evaluate(() => { const c = (navigator as unknown as { connection?: { saveData?: boolean; effectiveType?: string } }).connection; return { kind: c?.effectiveType, saves: c?.saveData }; }));
      expect(broken).toEqual([]);
      // The phone's line is slow for sure; a laptop may find a busy line slow by itself, and then its look is a tap away too.
      say(`${name} came first`, came);
      if (touch) expect(came).toBe('saver');
      else expect(['preview', 'saver']).toContain(came);
      await useItNoted();
      await layer().waitFor({ timeout: 20_000 }).catch(async error => {
        say(`${name} the layer`, await page.evaluate(() => ({ corner: document.querySelector('.fy-face button')?.textContent, layer: [...(document.querySelector('.fy-face')?.attributes ?? [])].map(one => `${one.name}=${one.value}`), real: [...document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open], [data-fy-real-ask]')].map(one => one.outerHTML.slice(0, 200)) })));
        await shot(`${name}-hidden`);
        throw error;
      });
      await cameUp();
      await isOn('single');
      await deaf(`${name} single`);
      await shot(`${name}-single`);
      say(`${name} single`, { place: await page.locator('.fy-face__chat').getAttribute('data-place'), box: await page.locator('.fy-face__chat').boundingBox() });
      // The ferret a person picks: our real chat fills the look.
      const row = await (await face())?.evaluate(() => {
        const box = document.querySelector('button.row')?.getBoundingClientRect();
        return box === undefined ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      });
      expect(row).not.toBeNull();
      if (touch) await page.touchscreen.tap(row?.x ?? 0, row?.y ?? 0);
      else await page.mouse.click(row?.x ?? 0, row?.y ?? 0);
      const inside = page.locator('.fy-face__chat');
      await inside.locator('[data-live-editor]').first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(2_500);
      await shot(`${name}-single-chat`);
      expect(await inside.innerText()).toContain('Please make me a look');
      say(`${name} single, picked`, { place: await inside.getAttribute('data-place'), box: await inside.boundingBox() });
      world.setProfile(CLEAN);
      // A window of the app, from the keyboard: whatever it is, the face goes away for it, and comes back after it.
      await page.locator('.fy-face__corner-button').click();
      await page.getByRole('menuitem', { name: 'Find' }).click();
      await page.waitForTimeout(4_000);
      await shot(`${name}-asking`);
      say(`${name} while something asks`, { asking: await page.locator('.fy-face[data-asking]').count(), visible: await layer().count() });
      expect(await layer().count()).toBe(0);
      expect(await page.locator('.fy-face[data-asking]').count()).toBe(1);
      await page.keyboard.press('Escape');
      await layer().waitFor({ timeout: 8_000 });
      await shot(`${name}-back-after-asking`);
      // Three opens within a minute put the Normal look back, as they should: this walk opens faster than a person does.
      await page.waitForTimeout(61_000);
      const reloaded = Date.now();
      await page.reload();
      const stands = await layer().waitFor({ timeout: 45_000 }).then(() => true, () => false);
      say(`${name} the look after a reload`, { ms: Date.now() - reloaded, stands });
      if (!stands) say('no look after a reload', await stuck());
      await shot(`${name}-reload`);
      say(`${name} after a reload`, { layer: await page.locator('.fy-face').count(), visible: await layer().count() });
      // A reload of a tab where the look was on the screen shows it again ...
      expect(await layer().count()).toBe(1);
      await isOn('single');
      // ... and an address opened by hand, a link or a notification shows its own page.
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      await page.waitForTimeout(3_000);
      say(`${name} by a link`, { visible: await layer().count() });
      expect(await layer().count()).toBe(0);
      await page.goto(`${world.siteOrigin}/look`);
      await page.waitForTimeout(3_000);
      await shot(`${name}-look-address`);
      say(`${name} at /look`, { layer: await layer().count(), url: new URL(page.url()).pathname });
      expect(await page.locator('.fy-face__stage iframe').count()).toBe(0);
      // By the address itself, not by the rule of the three quick opens.
      expect(await page.getByText('three times in a minute').count()).toBe(0);
      expect(new URL(page.url()).pathname).not.toBe('/look');
    }));

    test('a line of the page that comes while a look is on is not pressed by a tap, not lost, and stands over nothing of ours', bounded(async () => {
      await size(width, height, touch);
      await use('single');
      // A real act of the ferret's menu over a slow line, so that its answer comes when the look is already on.
      // The chat's own Options; the list of ferrets has a button of that name too, and stands before it on a laptop.
      const own1 = page.locator('[data-modes-trigger]:visible');
      await ((await own1.count()) > 0 ? own1 : page.locator('button[aria-label*="ptions"]:visible')).first().click();
      const act = page.locator('[data-hypermedia-switch]:visible').first();
      await act.waitFor({ timeout: 20_000 });
      for (const end = Date.now() + 20_000; Date.now() < end && !(await act.isEnabled()); ) await page.waitForTimeout(100);
      // Its request leaves over a line of 4 s one way; everything after it finds a clean one, so the look stands BEFORE the answer comes.
      world.setProfile({ kbps: 0, loss: 0, name: 'a late answer', rttMs: 8_000 });
      say(`${name} the act`, 'pressing');
      await act.click({ timeout: 10_000 });
      await Bun.sleep(300);
      world.setProfile(CLEAN);
      say(`${name} the act`, 'pressed');
      await page.keyboard.press('Escape');
      // On a laptop the menu may stay (its pressed button went grey and Escape reached nobody): then its own button shuts it.
      await page.waitForTimeout(100);
      const menu = page.locator('.fy-modes__popover:visible');
      const stayed = await menu.count();
      say(`${name} Options after Escape`, { stayed });
      if (stayed > 0) await page.locator('[data-modes-trigger]:visible').first().click({ timeout: 5_000 });
      await useItNoted();
      await cameUp();
      const onAt = Date.now();
      const pageLine = page.locator('[data-page-line]').first();
      await pageLine.waitFor({ timeout: 30_000 });
      const cameAfter = Date.now() - onAt;
      const cross = await pageLine.getByRole('button', { name: 'Dismiss' }).boundingBox();
      if (cross === null) throw new Error('no Dismiss on the line');
      const hit = { x: cross.x + cross.width / 2, y: cross.y + cross.height / 2 };
      if (touch) await page.touchscreen.tap(hit.x, hit.y);
      else await page.mouse.click(hit.x, hit.y);
      const pressedAfter = Date.now() - onAt - cameAfter;
      await page.waitForTimeout(150);
      const stillThere = await pageLine.count();
      say(`${name} a line came`, { cameAfter, kind: await pageLine.getAttribute('data-page-line').catch(() => null), pressedAfter, stillThere });
      world.setProfile(CLEAN);
      await shot(`${name}-line-over-look`);
      expect(cameAfter).toBeGreaterThan(20);
      expect(pressedAfter).toBeLessThan(700);
      expect(stillThere).toBe(1);
      /** Which of our own things a line of the page lies over. */
      const under = async (what: string): Promise<string[]> =>
        await page.evaluate(selector => {
          const lines = [...document.querySelectorAll('[data-page-line]')].map(one => one.getBoundingClientRect());
          return [...document.querySelectorAll(selector)]
            .filter(one => {
              const box = one.getBoundingClientRect();
              return box.width > 0 && lines.some(line => line.left < box.right && box.left < line.right && line.top < box.bottom && box.top < line.bottom);
            })
            .map(one => (one.textContent ?? '').slice(0, 40) || one.tagName);
        }, what);
      expect(await under('.fy-face__corner button, [data-live-editor]')).toEqual([]);
      // Normal look: the line is still there, below ours, and each of our three buttons takes a press.
      await page.locator('.fy-face__normal').click();
      const ours = page.locator('.fy-face__notice');
      await ours.waitFor({ timeout: 5_000 });
      await page.waitForTimeout(1_000);
      await shot(`${name}-line-after-normal`);
      const measure = async () => ({
        lines: await pageLine.count(),
        over: await under('.fy-face__notice, .fy-face__notice button, [data-live-editor]'),
        free: await ours.evaluate(bar =>
        [...bar.querySelectorAll('button')]
          .filter(one => {
            const box = one.getBoundingClientRect();
            const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return top !== null && one.contains(top);
          })
          .map(one => one.textContent ?? ''),
        ),
      });
      const after = await measure();
      say(`${name} the line after Normal look`, after);
      expect(after.lines).toBe(1);
      expect(after.over).toEqual([]);
      expect(after.free).toEqual(['Back to my look', 'Dismiss', 'Remove this look']);
      if (touch) {
        // A phone with its keyboard up: hardly any height is left.
        await size(390, 430, true);
        await page.waitForTimeout(500);
        await shot(`${name}-line-short-window`);
        const short = await measure();
        say(`${name} the line in a window of 430`, short);
        await size(width, height, true);
        expect(short.free).toEqual(['Back to my look', 'Dismiss', 'Remove this look']);
        // An answer leaves by itself after 10 s: while it stands it lies over nothing of ours.
        expect(short.over).toEqual([]);
      }
      await ours.getByRole('button', { name: 'Remove this look' }).click();
      await ours.waitFor({ state: 'detached', timeout: 5_000 });
    }));
  });

/** What the machine's own table holds open, by kind: what every count comes from. */
const held = async (): Promise<string> => {
  for await (const path of new Bun.Glob('**/asks.sqlite').scan({ cwd: world.daemon.home, absolute: true })) {
    const db = new Database(path, { readonly: true });
    const rows = db.query("SELECT id, kind, waiting, raise_key, snoozed_until, title FROM asks WHERE state = 'open'").all();
    const groups = db.query("SELECT kind, waiting, count(*) AS n FROM asks WHERE state = 'open' GROUP BY 1, 2").all();
    db.close();
    return JSON.stringify({ groups, rows });
  }
  return 'no table';
};

/** How many wait for the owner, by the table. A number shown too high BEFORE (an ended request is still counted) is Asks' own piece. */
const waiting = async (): Promise<number> =>
  (JSON.parse(await held()) as { groups: { waiting: string; n: number }[] }).groups
    .filter(group => group.waiting === 'owner')
    .reduce((sum, group) => sum + group.n, 0);

/** An ask of the talking ferret, as a ferret raises one: made-up words. */
const raise = async (title: string): Promise<void> => {
  const call = world.adminCall as unknown as (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
  const answered = await call(
    'POST',
    `/v1/ferrets/${TALK_FERRET}/agenda`,
    {
      action: 'add',
      ask: { kind: 'multiple-choice', options: [{ label: 'Red' }, { label: 'Blue' }] },
      context: 'Nothing else waits on it.',
      howToResolve: 'Pick one.',
      premise: 'The fence is almost done.',
      subject: title,
      title,
      why: 'Made-up words for a walk.',
    },
    TALK_FERRET,
  );
  say('raised', { status: answered.status, says: answered.text.slice(0, 160) });
  expect(answered.status).toBe(200);
};
const counted = async (): Promise<number> =>
  await page.evaluate(() => {
    const said = [...document.querySelectorAll('.fy-face__needs')].map(one => /^(\d+) needs? you/u.exec(one.textContent ?? '')?.[1]);
    return Number(said.find(one => one !== undefined) ?? 0);
  });

/** At how many of 81 places the look is DRAWN: by its box and its styles. A window that asks makes all behind it inert, so asking "what is at this place" would answer nothing there, look or no look. */
const drawnAt = async (): Promise<number> =>
  await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.fy-face__stage iframe')].filter(one => one.closest('.fy-face__chat') === null && one.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })).map(one => one.getBoundingClientRect());
    let count = 0;
    for (let x = 1; x < 10; x += 1)
      for (let y = 1; y < 10; y += 1) {
        const [left, top] = [(innerWidth * x) / 10, (innerHeight * y) / 10];
        if (boxes.some(box => left >= box.left && left < box.right && top >= box.top && top < box.bottom)) count += 1;
      }
    return count;
  });

/** A change a ferret could write on the disk, which waits for the owner: an MCP server where that is held (4663), else a text for every ferret. */
const HELD = [
  ['mcp/garden-tools', 'command: npx\nargs:\n  - garden-tools\n'],
  ['instructions/garden', 'text: Be brief.\n'],
] as const;
const stateOf = async (path: string): Promise<string> => {
  const answer = await world.adminCall('GET', `/v1/config/file?path=${encodeURIComponent(path)}`);
  return answer.status === 200 ? String((JSON.parse(answer.text) as { state?: string }).state) : `HTTP ${answer.status}`;
};
const hold = async (): Promise<string> => {
  // Another name each time: a card once put off with "Not now" stays away, by its path.
  for (const [kind, words] of HELD) {
    const path = `${kind}-${crypto.randomUUID().slice(0, 6)}.yaml`;
    const file = join(world.daemon.home, 'config', path);
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, words, { mode: 0o600 });
    let state = '';
    for (const end = Date.now() + 10_000; Date.now() < end && state !== 'pending'; await Bun.sleep(100)) state = await stateOf(path);
    say('a change written on the disk', { path, state });
    if (state === 'pending') return path;
    await rm(file, { force: true });
  }
  throw new Error('no change is held');
};
const letGo = async (path: string): Promise<void> => {
  const status = await world.adminCall('GET', '/v1/config/status');
  for (const one of (JSON.parse(status.text) as { pending?: { path: string; etag: string }[] }).pending ?? [])
    if (one.path === path) await world.adminCall('POST', '/v1/config/discard', { etag: one.etag, path });
  await rm(join(world.daemon.home, 'config', path), { force: true });
  let state = 'pending';
  for (const end = Date.now() + 10_000; Date.now() < end && state === 'pending'; await Bun.sleep(100)) state = await stateOf(path);
};

for (const [name, width, height, touch] of [
  ['1280', 1280, 800, false],
  ['390', 390, 844, true],
] as const)
  describe(`a real change waits for the owner at ${name}`, () => {
    test('its window opens and the look is away; so it is with the chat open in the look', bounded(async () => {
      await size(width, height, touch);
      await use('garden');
      await useItNoted();
      await cameUp();
      await isOn('garden');
      await deaf(`${name} garden, before a real change`);
      const before = await drawnAt();
      let path = await hold();
      try {
        const asks = page.locator('[data-requests-modal] [data-held-change]');
        await asks.first().waitFor({ timeout: 20_000 });
        await page.waitForTimeout(500);
        await shot(`${name}-a-real-change`);
        const now = {
          before,
          buttons: await page.getByRole('dialog').first().getByRole('button').allInnerTexts(),
          drawn: await drawnAt(),
          visible: await layer().count(),
          oneLock: await without('.fy-face__stage { visibility: visible !important; }', drawnAt),
          without: await without('.fy-face__stage, .fy-face__stage iframe { visibility: visible !important; }', drawnAt),
          words: (await page.getByRole('dialog').first().innerText()).slice(0, 300),
        };
        say(`${name} a real change waits`, now);
        expect(before).toBeGreaterThan(40);
        expect({ drawn: now.drawn, visible: now.visible }).toEqual({ drawn: 0, visible: 0 });
        // Two locks hold it: the layer's rule and the frame's own style. With the first one taken away the second still holds;
        // the control: with both taken away the look is there again, behind the window that asks.
        expect(now.oneLock).toBe(0);
        expect(now.without).toBeGreaterThan(40);
        await page.getByRole('dialog').first().getByRole('button', { name: 'Not now' }).first().click({ timeout: 10_000 });
        await page.locator('.fy-face__stage[data-shown]').waitFor({ timeout: 10_000 });
        await page.waitForTimeout(1_500);
        say(`${name} after Not now`, { drawn: await drawnAt(), visible: await layer().count() });
        await letGo(path);
        // The same with the real chat open in the look: the window comes, no look is drawn, and our chat is still there afterwards.
        const at = await (await face())?.evaluate(() => {
          const box = document.querySelector('[data-open="1"]')?.getBoundingClientRect();
          return box === undefined ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        });
        if (touch) await page.touchscreen.tap(at?.x ?? 0, at?.y ?? 0);
        else await page.mouse.click(at?.x ?? 0, at?.y ?? 0);
        const chat = page.locator('.fy-face__chat[data-place="whole"]');
        await chat.waitFor({ timeout: 10_000 });
        path = await hold();
        await asks.first().waitFor({ timeout: 20_000 });
        await page.waitForTimeout(500);
        await shot(`${name}-a-real-change-over-the-chat`);
        const inChat = { chat: await chat.count(), drawn: await drawnAt(), visible: await layer().count() };
        say(`${name} a real change waits, chat open`, inChat);
        expect({ drawn: inChat.drawn, visible: inChat.visible }).toEqual({ drawn: 0, visible: 0 });
        // Refuse asks no passkey; the card says what happened and leaves by itself.
        await page.locator('[data-held-change-refuse]').first().click({ timeout: 10_000 });
        await asks.first().waitFor({ state: 'detached', timeout: 20_000 });
        await page.waitForTimeout(1_500);
        say(`${name} after Refuse, chat open`, { chat: await chat.count(), editor: await page.locator('.fy-face__chat [data-live-editor]').count(), visible: await layer().count() });
        expect(await chat.count()).toBe(1);
      } finally {
        await letGo(path);
      }
    }));
  });

for (const [name, width, height, touch] of [
  ['1280', 1280, 800, false],
  ['390', 390, 844, true],
] as const)
  describe(`something waits elsewhere at ${name}`, () => {
    test('the look stays, the number is right, and a press on that ferret opens its chat', bounded(async () => {
      await size(width, height, touch);
      await use('garden');
      await useItNoted();
      await cameUp();
      await isOn('garden');
      await deaf(`${name} garden`);
      await page.waitForTimeout(3_000);
      // The number BEFORE anything is asked is held against the table too; said at the end, so that the rest is seen as well.
      const tableFirst = await waiting();
      for (const end = Date.now() + 10_000; Date.now() < end && (await counted()) !== tableFirst; ) await page.waitForTimeout(100);
      const before = await counted();
      const summary = await world.adminCall('GET', '/v1/agenda/asks');
      say(`${name} before the ask`, { before, open: summary.text.slice(0, 500) });
      const tableBefore = await waiting();
      say(`${name} the table before`, (await held()).slice(0, 900));
      const title = touch ? 'When shall the painters come to the house?' : 'Which colour for the fence?';
      await raise(title);
      const list = await world.adminCall('GET', '/v1/agenda/asks');
      say(`${name} the machine holds`, (list.text.match(/"ref":[^{}]*?"waiting":"[a-z]+"/gu) ?? []).join(' | ').slice(0, 900));
      const began = Date.now();
      while (Date.now() - began < 20_000 && (await counted()) !== (await waiting())) await page.waitForTimeout(100);
      say(`${name} the table after`, (await held()).slice(0, 900));
      say(`${name} counted`, { after: await counted(), ms: Date.now() - began });
      await shot(`${name}-after-the-ask`);
      const other = await context.newPage();
      await other.goto(`${world.siteOrigin}/app/`);
      await other.getByRole('button', { name: 'Skip for now' }).first().click({ timeout: 8_000 }).catch(() => undefined);
      await other.waitForTimeout(6_000);
      await other.screenshot({ path: `${shots}/${name}-first-page.jpg`, quality: 78, type: 'jpeg' });
      say(`${name} the first page says`, (await other.locator('main').first().innerText().catch(() => '')).slice(0, 500));
      await other.close();
      say(`${name} the look itself says`, await (await face())?.evaluate(() => [...document.querySelectorAll('[data-open]')].map(one => one.getAttribute('aria-label'))));
      expect(await waiting()).toBe(tableBefore + 1);
      expect(await counted()).toBe(await waiting());
      // It counts, and it does not take the look away.
      await page.waitForTimeout(3_000);
      expect(await layer().count()).toBe(1);
      await shot(`${name}-waits-elsewhere`);
      const told = await (await face())?.evaluate(() => [...document.querySelectorAll('[data-open]')].map(one => [one.getAttribute('data-open'), one.getAttribute('aria-label')]));
      say(`${name} the ferrets now`, told);
      expect(JSON.stringify(told)).toMatch(/need/iu);
      const at = await (await face())?.evaluate(() => {
        const one = [...document.querySelectorAll('[data-open]')].find(each => /need/iu.test(each.getAttribute('aria-label') ?? ''));
        const box = one?.getBoundingClientRect();
        return box === undefined ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      });
      expect(at).not.toBeNull();
      if (touch) await page.touchscreen.tap(at?.x ?? 0, at?.y ?? 0);
      else await page.mouse.click(at?.x ?? 0, at?.y ?? 0);
      const chat = page.locator('.fy-face__chat');
      await chat.locator('[data-live-editor]').first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(3_000);
      await shot(`${name}-its-real-ask`);
      const words = await chat.innerText();
      const open = await waiting();
      say(`${name} its chat`, { agenda: /Agenda · .*/u.exec(words)?.[0], look: await layer().count(), open });
      // The chat names how many wait and leads to them; the question itself stands on its own page.
      expect(words).toContain(`Agenda · ${open} ${open === 1 ? 'needs' : 'need'} you`);
      await chat.locator('[data-agenda-line]').first().click();
      const oldest = page.getByText(/Which colour for the fence\?|When shall the painters come/u).locator('visible=true').first();
      const came = await oldest.waitFor({ timeout: 20_000 }).then(() => true, () => false);
      const seen = came && (await oldest.evaluate(one => { const box = one.getBoundingClientRect(); const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return at !== null && at.closest('.fy-face__stage') === null; }));
      await shot(`${name}-the-question`);
      say(`${name} the question itself`, { came, look: await layer().count(), path: new URL(page.url()).pathname.replace(/[A-Za-z0-9_-]{20,}/gu, '…'), seen });
      expect(came).toBe(true);
      expect(seen).toBe(true);
      expect({ before }).toEqual({ before: tableFirst });
    }));
  });

/** Every web process of OUR WebKit: how long its main thread worked and how long it stood in line for a processor (Linux counts both, in ns). */
const threads = async (): Promise<Map<number, { name: string; waited: number; worked: number }>> => {
  const { readdir, readFile } = await import('node:fs/promises');
  const parent = new Map<number, number>();
  const name = new Map<number, string>();
  for (const one of await readdir('/proc')) {
    if (!/^\d+$/u.test(one)) continue;
    const stat = await readFile(`/proc/${one}/stat`, 'utf8').catch(() => '');
    const cut = stat.lastIndexOf(')');
    if (cut < 0) continue;
    parent.set(Number(one), Number(stat.slice(cut + 2).split(' ')[1]));
    name.set(Number(one), stat.slice(stat.indexOf('(') + 1, cut));
  }
  const root = Number(process.env.FY_WEBKIT_ROOT ?? 0);
  const out = new Map<number, { name: string; waited: number; worked: number }>();
  for (const [id, called] of name) {
    let up = id;
    for (let n = 0; n < 12 && up > 1 && up !== root; n += 1) up = parent.get(up) ?? 0;
    if (up !== root || root === 0) continue;
    const [worked, waited] = (await readFile(`/proc/${id}/task/${id}/schedstat`, 'utf8').catch(() => '0 0')).split(' ').map(Number);
    out.set(id, { name: called, waited: waited ?? 0, worked: worked ?? 0 });
  }
  return out;
};
/** Twenty seconds of one state: the pauses as our rule counts them, and beside them what each main thread did. */
const watchState = async (what: string): Promise<void> => {
  await page.waitForTimeout(5_000);
  const load = async (): Promise<string> => (await Bun.file('/proc/loadavg').text()).split(' ')[0] ?? '';
  const [before, loadBefore, from] = [await threads(), await load(), Date.now()];
  await page.waitForTimeout(20_000);
  const [after, loadAfter] = [await threads(), await load()];
  const ms = Date.now() - from;
  const said = await page.evaluate(low => {
    const pauses = ((window as unknown as { pauses?: [number, number][] }).pauses ?? []).filter(one => one[0] >= low).map(one => [one[0] - low, one[1]] as [number, number]);
    return { frames: document.querySelectorAll('iframe').length, notice: (document.body.innerText.match(/[^\n]*(made the app slow|made the page slow)[^\n]*/gu) ?? []).slice(0, 2), pauses };
  }, from);
  const share = (n: number): number => Math.round(n / 1e6 / ms * 100);
  const did = [...after].flatMap(([id, now]) => { const then = before.get(id); return then === undefined ? [] : [{ name: now.name, waits: share(now.waited - then.waited), works: share(now.worked - then.worked) }]; }).filter(one => one.works + one.waits > 2).sort((a, b) => b.works - a.works).slice(0, 6);
  const over = said.pauses.filter(one => one[1] > 250);
  say(`state ${what}`, { counted: over.reduce((all, one) => all + one[1], 0), did, frames: said.frames, load: [loadBefore, loadAfter], notice: said.notice, pauses: said.pauses, seconds: Math.round(ms / 1000) });
};
const chatOpen = async (): Promise<void> => {
  const at = await (await face())?.evaluate(() => { const box = document.querySelector('[data-open="1"]')?.getBoundingClientRect(); return box === undefined ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 }; });
  if (at === null || at === undefined) throw new Error('no ferret to press');
  await page.touchscreen.tap(at.x, at.y);
  await page.locator('.fy-face__chat [data-live-editor]').first().waitFor({ timeout: 30_000 });
};
const chatShut = async (): Promise<void> => { await page.locator('.fy-face__chat').getByRole('button', { name: 'Back' }).first().click({ timeout: 20_000 }); await page.waitForTimeout(1_000); };
const still = async (on: boolean): Promise<void> => await page.emulateMedia({ reducedMotion: on ? 'reduce' : 'no-preference' });
/** The look on the screen, again if our rule ended it. */
const lookUp = async (): Promise<void> => {
  if ((await page.locator('.fy-face__stage[data-shown]').count()) > 0) return;
  say('state: the look had to be put on again', {});
  await page.goto(chatUrl(world));
  await use('garden');
  await useItNoted();
  await cameUp();
};
test('probe states', bounded(async () => {
  await size(390, 844, true);
  const text = await Bun.file(`${starters}garden.html`).text();
  const off = async (what: string): Promise<void> => {
    await page.goto(new URL('/look', page.url()).href);
    await page.waitForTimeout(2_000);
    await page.goto(chatUrl(world));
    await page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 });
    await watchState(what);
  };
  await off('look off, short chat');
  await use('garden'); await useItNoted(); await cameUp(); await isOn('garden');
  await page.waitForTimeout(3_000);
  for (const round of [1, 2]) {
    await lookUp(); await watchState(`look alone, moving, short chat, ${round}`);
    await still(true); await watchState(`look alone, STILL, short chat, ${round}`); await still(false);
    await chatOpen(); await watchState(`chat open, moving, short chat, ${round}`);
    if (await layer().count()) { await still(true); await watchState(`chat open, STILL, short chat, ${round}`); await still(false); await chatShut(); }
  }
  // As late in the walk: a chat with 24 looks in it.
  for (let n = 0; n < 24; n += 1) world.talk?.transcript.append([`A look number ${n}.\n\n\`\`\`fy-render\ntype: html\nalt: garden\n---\n${text.replace('</title>', ` ${n}</title>`)}\n\`\`\`\n`]);
  await off('look off, long chat');
  await use('garden'); await useItNoted(); await cameUp();
  await page.waitForTimeout(3_000);
  for (const round of [1, 2]) {
    await lookUp(); await chatOpen(); await watchState(`chat open, moving, LONG chat, ${round}`);
    if (await layer().count()) { await still(true); await watchState(`chat open, STILL, LONG chat, ${round}`); await still(false); await chatShut(); }
  }
}, 14));
test('probe states, a second window with a look beside it', bounded(async () => {
  await size(1280, 800, false);
  await use('garden'); await useItNoted(); await cameUp();
  await size(390, 844, true);
  await page.goto(chatUrl(world));
  await use('garden'); await useItNoted(); await cameUp();
  await page.waitForTimeout(3_000);
  for (const round of [1, 2]) {
    await lookUp(); await watchState(`look alone, moving, SECOND WINDOW, ${round}`);
    await chatOpen(); await watchState(`chat open, moving, SECOND WINDOW, ${round}`);
    if (await layer().count()) await chatShut();
  }
}, 9));

describe('back from another app at 390', () => {
  // A phone stops an app that goes behind another one at once and tells it so just before. Here the page is told the same, and then its clock
  // stands still: in Chrome the page is frozen, in WebKit (which has no such switch) its thread is held.
  test('the look is still there after 5, 8 and 20 seconds, and a tap opens the chat', bounded(async () => {
    await size(390, 844, true);
    await use('garden');
    await useItNoted();
    await cameUp();
    await isOn('garden');
    const gone: unknown[] = [];
    for (const ms of [5_000, 8_000, 20_000]) {
      await page.waitForTimeout(3_000);
      await page.evaluate(away => {
        const until = Date.now() + away;
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (Date.now() < until ? 'hidden' : 'visible') });
        document.dispatchEvent(new Event('visibilitychange'));
        setTimeout(() => document.dispatchEvent(new Event('visibilitychange')), away);
      }, ms);
      if (webkitAt === '') {
        const line = await context.newCDPSession(page);
        await line.send('Page.setWebLifecycleState', { state: 'frozen' });
        await Bun.sleep(ms);
        await line.send('Page.setWebLifecycleState', { state: 'active' });
        await line.detach();
      } else
        await page.evaluate(away => {
          for (const until = Date.now() + away; Date.now() < until; );
        }, ms);
      await page.waitForTimeout(3_000);
      const words = await page.evaluate(() => {
        Reflect.deleteProperty(document, 'visibilityState');
        return document.body.innerText.match(/[^\n]*(made the app slow|made the page slow|stopped answering)[^\n]*/gu) ?? [];
      });
      const there = (await page.locator('.fy-face__stage[data-shown]').count()) > 0;
      if (!there || words.length > 0) gone.push({ ms, there, words });
      if (!there) {
        await page.goto(chatUrl(world));
        await use('garden');
        await useItNoted();
        await cameUp();
      }
    }
    say('back from another app', { gone });
    expect(gone).toEqual([]);
    const at = await (await face())?.evaluate(() => {
      const box = document.querySelector('[data-open="1"]')?.getBoundingClientRect();
      return box === undefined ? null : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    await page.touchscreen.tap(at?.x ?? 0, at?.y ?? 0);
    await page.locator('.fy-face__chat[data-place="whole"]').waitFor({ timeout: 5_000 });
  }, 6));
});
