/** THE WHOLE WAY, once: a ferret sends a face, the preview, "Use this look", the face over the app, a press, the real chat, Normal look. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(600_000);
const shots = process.env.FY_FACE_SHOTS_DIR ?? '/tmp/face-shots';
const starters = new URL('../../src/face/kit/starters/', import.meta.url).pathname;
let world: World;
let page: Page;
let context: Awaited<ReturnType<World['phone']>>['context'];
const heard: string[] = [];

const listen = (): void => {
  page.on('console', message => {
    if (message.type() === 'error') heard.push(message.text().slice(0, 300));
  });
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
  page = await context.newPage();
  wide = { context, page };
  listen();
  await pair();
};
/** Pairs one more window with the machine, as a person does, and makes it the page of the walk. */
const pair = async (): Promise<void> => {
  const target = await world.pairTarget();
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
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
  phone = await world.phone();
  ({ context, page } = phone);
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
  if (!touch) return await laptop(width, height);
  ({ context, page } = phone);
  await page.setViewportSize({ height, width });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: touch });
  await cdp.send('Emulation.setDeviceMetricsOverride', { deviceScaleFactor: 1, height, mobile: touch, width });
};
let step = 0;
const shot = async (name: string): Promise<void> => {
  step += 1;
  await page.screenshot({ path: `${shots}/${String(step).padStart(2, '0')}-${name}.jpg`, quality: 78, type: 'jpeg' });
};
const say = (what: string, value: unknown): void => console.log(`WALK ${what}: ${JSON.stringify(value)}`);
const layer = () => page.locator('.fy-face[data-visible]');
/** The face over the app, never the one of the preview. */
const face = async () => await (await page.locator('.fy-face__stage iframe').elementHandle({ timeout: 1_000 }).catch(() => null))?.contentFrame();

/** What only this look says: which one stands on the screen, not whether one does. */
const OWN_WORDS: Record<string, RegExp> = { garden: /curled up/u, single: /Pick a ferret to talk to/u };
const isOn = async (starter: string): Promise<void> => {
  let words = '';
  for (const end = Date.now() + 15_000; Date.now() < end && !OWN_WORDS[starter]?.test(words); await page.waitForTimeout(200))
    words = (await (await face())?.evaluate(() => document.body.innerText || document.body.textContent || '').catch(() => '')) ?? '';
  say(`${starter} is on`, words.slice(0, 120));
  expect(words).toMatch(OWN_WORDS[starter] as RegExp);
};

/** What the chat drew AFTER this sentence of mine: the new preview, the button that waits for a tap, or nothing yet. Never an older look. */
const MINE = 'data-walk-mine';
const found = new Set<string>();
const mine = async (asked: string): Promise<'preview' | 'saver' | 'nothing'> => {
  const now = await page.evaluate(
    ([words, mark, before]) => {
      for (const old of document.querySelectorAll(`[${mark}]`)) old.removeAttribute(mark);
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let said: Node | null = null;
      for (let at = walk.nextNode(); at !== null; at = walk.nextNode()) if (at.textContent?.includes(words)) said ??= at;
      const all = [...document.querySelectorAll('.fy-face-preview, [data-tap-to-load]')];
      const next = said === null ? undefined : all.find(one => ((said as Node).compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
      const after = next ?? (before ? all.at(-1) : undefined);
      after?.setAttribute(mark, 'true');
      return after === undefined ? 'nothing' : after.matches('.fy-face-preview') ? 'preview' : 'saver';
    },
    [asked, MINE, found.has(asked)] as const,
  );
  if (now !== 'nothing') found.add(asked);
  return now;
};
const useIt = () => page.locator(`[${MINE}] button`, { hasText: /^Use this look$/u });

const use = async (starter: string): Promise<'preview' | 'saver' | 'nothing'> => {
  await page.goto(chatUrl(world));
  await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
  // A made-up name for the machine: its own is the server's, and stands in the stills.
  const machine = page.getByLabel("Machine name").first();
  if (await machine.isVisible().catch(() => false)) {
    await machine.fill("My computer");
    await page.getByRole("button", { name: "Save name" }).first().click({ timeout: 3_000 }).catch(() => undefined);
  }
  await page.getByRole("button", { name: "Not now" }).first().click({ timeout: 1_500 }).catch(() => undefined);
  const written = await Bun.file(`${starters}${starter}.html`).text();
  const mark = crypto.randomUUID().slice(0, 6);
  const asked = `Please make me a look, a ${starter}, ${mark}`;
  const file = written.replace('</title>', ` ${mark}</title>`);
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
  world.talk?.transcript.append([`Here is your new look.\n\n\`\`\`fy-render\ntype: html\nalt: ${starter}\n---\n${file}\n\`\`\`\n`]);
  const button = useIt();
  let now = await mine(asked);
  for (const end = Date.now() + 40_000; Date.now() < end && now === 'nothing'; now = await mine(asked)) await page.waitForTimeout(100);
  const first = now;
  // On a slow line the chat saves data: a person taps ONCE, and then the look is loaded and stays.
  if (now === 'saver') {
    await shot(`${starter}-tap-to-load`);
    await page.locator(`[${MINE}]`).click();
    const seen: string[] = [];
    for (let n = 0; n < 24; n += 1) {
      seen.push(await mine(asked));
      await page.waitForTimeout(250);
    }
    say(`${starter} after one tap on Tap to load`, seen.join(' '));
    expect(seen.at(-1)).toBe('preview');
    // Once there it does not go back to waiting for a tap.
    expect(seen.slice(seen.indexOf('preview'))).not.toContain('saver');
  }
  await button.waitFor({ timeout: 40_000 }).catch(async () => {
    await shot(`no-button-${starter}`);
    throw new Error(`no button (${await mine(asked)}); the chat says: ${(await page.locator('main').first().innerText().catch(() => '')).slice(-900)}`);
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
  expect(await mine(asked)).toBe('preview');
  say(`${starter} preview`, { enabled: await button.isEnabled(), frames: page.frames().filter(frame => frame.url().includes('fy-')).map(frame => frame.url().split('/').pop()) });
  return first;
};

for (const [name, width, height, touch] of [
  ['1280', 1280, 800, false],
  ['390', 390, 844, true],
] as const)
  describe(`the whole way at ${name}`, () => {
    test('from a sentence in the chat to the real chat in the face, and back', async () => {
      await size(width, height, touch);
      await use('garden');
      await shot(`${name}-preview`);
      expect(await page.locator('.fy-face[data-visible]').count()).toBe(0);
      await useIt().click();
      await layer().waitFor({ timeout: 20_000 }).catch(async error => {
        say(`${name} the layer`, await page.evaluate(() => ({ corner: document.querySelector('.fy-face button')?.textContent, layer: [...(document.querySelector('.fy-face')?.attributes ?? [])].map(one => `${one.name}=${one.value}`), real: [...document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open], [data-fy-real-ask]')].map(one => one.outerHTML.slice(0, 200)) })));
        await shot(`${name}-hidden`);
        throw error;
      });
      await isOn('garden');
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
        say(`${name} ${when}`, {
          app: await page.evaluate(() => ({ cover: document.querySelectorAll('[data-fy-face-cover]').length, layer: [...(document.querySelector('.fy-face')?.attributes ?? [])].map(one => one.name).join(' '), chat: [...(document.querySelector('.fy-face__chat')?.attributes ?? [])].map(one => `${one.name}=${one.value.slice(0, 40)}`) })),
          face: await (await face())?.evaluate(() => ({ kept: (window as unknown as { kept: unknown[] }).kept.slice(-8), parts: [...document.querySelectorAll('fy-part, [data-part]')].map(one => { const box = one.getBoundingClientRect(); return [one.outerHTML.slice(0, 90), box.x, box.y, box.width, box.height]; }), text: document.body.innerText.slice(0, 160) })).catch(error => String(error).slice(0, 120)),
        });
      };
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
      expect(await page.getByText('This look is in use').count()).toBe(0);
    });

    test('with the single chat, and hidden while a window of the app is open', async () => {
      await size(width, height, touch);
      if (touch)
        await page.addInitScript(() => {
          Object.defineProperty(navigator, 'connection', { configurable: true, value: { effectiveType: '2g', saveData: true } });
        });
      expect(await use('single')).toBe(touch ? 'saver' : 'preview');
      await useIt().click();
      await layer().waitFor({ timeout: 20_000 }).catch(async error => {
        say(`${name} the layer`, await page.evaluate(() => ({ corner: document.querySelector('.fy-face button')?.textContent, layer: [...(document.querySelector('.fy-face')?.attributes ?? [])].map(one => `${one.name}=${one.value}`), real: [...document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open], [data-fy-real-ask]')].map(one => one.outerHTML.slice(0, 200)) })));
        await shot(`${name}-hidden`);
        throw error;
      });
      await isOn('single');
      await page.waitForTimeout(3_000);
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
      await page.reload();
      await page.waitForTimeout(6_000);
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
    });
  });

/** What the machine's own table holds open, by kind: what every count comes from. */
const held = async (): Promise<string> => {
  for await (const path of new Bun.Glob('**/asks.sqlite').scan({ cwd: world.daemon.home, absolute: true })) {
    const db = new Database(path, { readonly: true });
    const rows = db.query("SELECT id, kind, waiting, raise_key, snoozed_until, title FROM asks WHERE state = 'open'").all();
    const groups = db.query("SELECT kind, waiting, count(*) AS n FROM asks WHERE state = 'open' GROUP BY 1, 2").all();
    db.close();
    return JSON.stringify({ groups, rows }).slice(0, 900);
  }
  return 'no table';
};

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

for (const [name, width, height, touch] of [
  ['1280', 1280, 800, false],
  ['390', 390, 844, true],
] as const)
  describe(`something waits elsewhere at ${name}`, () => {
    test('the look stays, the number is right, and a press on that ferret opens its chat', async () => {
      await size(width, height, touch);
      await use('garden');
      await useIt().click();
      await layer().waitFor({ timeout: 20_000 });
      await isOn('garden');
      await page.waitForTimeout(3_000);
      const before = await counted();
      const summary = await world.adminCall('GET', '/v1/agenda/asks');
      say(`${name} before the ask`, { before, open: summary.text.slice(0, 500) });
      say(`${name} the table before`, await held());
      const title = `Which colour for the fence, ${name}?`;
      await raise(title);
      const list = await world.adminCall('GET', '/v1/agenda/asks');
      say(`${name} the machine holds`, (list.text.match(/"ref":[^{}]*?"waiting":"[a-z]+"/gu) ?? []).join(' | ').slice(0, 900));
      const began = Date.now();
      while (Date.now() - began < 20_000 && (await counted()) === before) await page.waitForTimeout(100);
      say(`${name} the table after`, await held());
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
      expect(await counted()).toBe(before + 1);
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
      say(`${name} its chat`, { look: await layer().count(), says: words.includes(title), words: words.slice(0, 300) });
      expect(words).toContain(title);
    });
  });
