/**
 * A LONG COMMAND IS SEEN TO ITS END BEFORE IT CAN BE ALLOWED, for real: the question stands on the real daemon, and real Chrome shows it on a low phone (390 x 660),
 * on the question's own page and in the Requests window. A short one comes free by itself, and a No never waits.
 *
 * Every word is made up. With FY_READ_END_SHOTS_DIR set it saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const shots = process.env.FY_READ_END_SHOTS_DIR;
const say = (line: string): void => void process.stderr.write(`[read-end] ${line}\n`);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const shot = async (page: Page, name: string): Promise<void> => {
  if (shots !== undefined) await page.screenshot({ path: `${shots}/${name}.png` });
};

let world: World;
let phone: Page;

const LONG = Array.from({ length: 24 }, (_, at) => `Bed ${at + 1}: water it at night, and write down how much.`);

/** A command of the ferret that stands at Ask me: the question GitHub's plugin raises, its shape word for word. */
const ask = async (id: string, words: readonly string[]): Promise<string> => {
  if (world.raiseAs === undefined) throw new Error('this world has no in-process daemon');
  return await world.raiseAs(
    'git-accounts',
    {
      kind: 'choice',
      title: `Tal wants to write in the garden book ${id}`,
      why: ['- Repository: `octo/garden`', '- Ferret: `Tal`', '', ...words].join('\n\n'),
      options: [{ label: 'Allow once' }, { label: 'No' }],
      about: { kind: 'ferret', ref: TALK_FERRET },
    },
    `ask-${id}`,
    `gh-ask:${id}:1`,
  );
};
const origin = (): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;

/** What stands on the page: whether the yes is free, and whether the end of the text is what a person sees at its place. */
const look = (page: Page) =>
  page.evaluate(() => {
    const inWindow = document.querySelector('[data-requests-modal]') !== null;
    /** Of the window while it stands, else of the question's page: the chat under both may hold the same question too. */
    const inFront = (each: Element): boolean => (each.closest('[data-ask-page]') === null) === inWindow;
    const button = (name: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[data-answer], [data-right-question-answer]')]
        .filter(inFront)
        .find(each =>
          name === 'No' ? each.textContent?.trim() === 'No' : each.textContent?.trim().startsWith('Allow'),
        );
    const end = [...document.querySelectorAll('[data-read-end]')].find(inFront);
    const text = end?.closest('[data-read-to-end]');
    const place = end?.getBoundingClientRect();
    const hit =
      place === undefined
        ? null
        : document.elementFromPoint(place.left + place.width / 2, place.top + place.height / 2);
    return {
      yes: button('yes')?.disabled === false,
      no: button('No')?.disabled === false,
      end: hit !== null && text?.contains(hit) === true,
      window: inWindow,
    };
  });
/** Looks on for a while without a touch: the yes is never free. */
const staysHeld = async (page: Page, why: string): Promise<void> => {
  for (let tries = 0; tries < 15; tries += 1) {
    expect((await look(page)).yes, why).toBe(false);
    await sleep(200);
  }
};
const comesFree = async (page: Page): Promise<void> => {
  for (let tries = 0; tries < 50; tries += 1) {
    if ((await look(page)).yes) return;
    await sleep(200);
  }
  await shot(page, `never-free-${Date.now() % 100_000}`);
  const stands = await page.evaluate(() => {
    const end = document.querySelector('[data-requests-modal] [data-request-end]');
    let box = end?.parentElement ?? null;
    while (box !== null && !/auto|scroll/u.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    const place = (each: Element | null | undefined) => {
      const at = each?.getBoundingClientRect();
      return at === undefined ? null : [at.top, at.bottom];
    };
    return {
      cardEnd: place(end),
      scrolls: box === null ? null : [box.scrollTop, box.clientHeight, box.scrollHeight, ...(place(box) ?? [])],
      buttons: [...document.querySelectorAll('button')].map(each => each.textContent),
      page: document.body.innerText.slice(0, 200),
    };
  });
  throw new Error(`the yes never came free: ${JSON.stringify({ ...(await look(page)), ...stands })}`);
};
/** By the keyboard alone: Tab until it stands on this part. */
const tabTo = async (what: string): Promise<void> => {
  for (let tries = 0; tries < 80; tries += 1) {
    await phone.keyboard.press('Tab');
    if (await phone.evaluate(part => document.activeElement?.matches(part) === true, what)) return;
  }
  throw new Error(`Tab never came to ${what}`);
};
const openPage = async (id: string): Promise<void> => {
  await phone.goto(`${origin()}/agenda/${TALK_FERRET}/${id}`);
  await phone.locator('[data-ask-page] [data-read-to-end]').first().waitFor({ timeout: 90_000 });
  await phone.locator('[data-ask-page] [data-answer]').first().waitFor({ timeout: 60_000 });
};
/** The relay lets in 30 new connections a minute, as the real one does, and a page opens about eight: a row begins when the ones before are forgotten. */
const forgotten = (): Promise<void> => sleep(61_000);
/** The window comes by itself for a question that waits; put off, the page under it is what is looked at. */
const putOff = async (): Promise<void> => {
  const later = phone.locator('[data-requests-later]');
  await later.waitFor({ timeout: 12_000 }).then(
    () => later.click(),
    () => undefined,
  );
};
const sayNo = async (): Promise<void> => {
  await sleep(800);
  await phone.locator('[data-ask-page] [data-answer]').filter({ hasText: 'No' }).first().click();
  await sleep(1_500);
};

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 41, relay: true, talk: true, board: false });
  const target = await world.pairTarget();
  phone = (await world.phone()).page;
  await phone.setViewportSize({ width: 390, height: 660 });
  await phone.goto(target.url);
  await phone.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(phone);
  await phone.getByRole('button', { name: 'Connect' }).click();
  const offer = phone.locator('[data-first-passkey-offer]');
  await phone.waitForFunction(
    () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
    null,
    { timeout: 90_000 },
  );
  if (await offer.isVisible())
    await phone
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(() => undefined);
  await phone.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});

test('on its own page a long command waits for its end, and the line over the buttons leads there', async () => {
  for (const lines of [4, 24]) {
    await forgotten();
    await openPage(await ask(`long-${lines}`, LONG.slice(0, lines)));
    await putOff();
    await phone.reload();
    await phone.locator('[data-ask-page] [data-answer]').first().waitFor({ timeout: 90_000 });
    await sleep(1_500);
    const first = await look(phone);
    say(`${lines} lines, untouched: ${JSON.stringify(first)}`);
    await shot(phone, `page-${lines}`);
    // Whatever the length: the yes is free exactly where the end is in sight.
    expect(first).toEqual({ yes: first.end, no: true, end: first.end, window: false });
    if (lines === 24) {
      expect(first.end).toBe(false);
      await staysHeld(phone, 'nobody has seen the end');
      await phone.locator('[data-read-first]').click();
      await comesFree(phone);
      expect((await look(phone)).end, 'nothing covers the end').toBe(true);
      await shot(phone, 'page-24-read');
    }
    await sayNo();
  }
});

test('by the keyboard alone: the line leads to the end, the yes comes free, and Enter on it allows', async () => {
  await forgotten();
  const asked = await ask('keys', LONG);
  await openPage(asked);
  await putOff();
  await sleep(1_500);
  await tabTo('[data-read-first]');
  await phone.keyboard.press('Enter');
  await comesFree(phone);
  await sleep(800);
  await tabTo('[data-ask-page] [data-answer]');
  expect(await phone.evaluate(() => document.activeElement?.textContent)).toMatch(/^Allow/u);
  await phone.keyboard.press('Enter');
  for (let tries = 0; ; tries += 1) {
    const read = JSON.parse((await world.adminCall('GET', `/v1/agenda/asks/${asked}`)).text) as { state?: string };
    if (read.state !== 'open') break;
    if (tries > 40) throw new Error('the yes never came to the machine');
    await sleep(500);
  }
});

test('a part that lies over the end from the start holds it back; without it the yes comes free by itself', async () => {
  await forgotten();
  // High enough for the whole text: only the part that lies over it stands between the end and the person.
  await phone.setViewportSize({ width: 390, height: 844 });
  const asked = await ask('covered', LONG.slice(0, 1));
  await openPage(asked);
  await putOff();
  await phone.addInitScript(() => {
    if (sessionStorage.getItem('foot') === 'gone') return;
    document.addEventListener('DOMContentLoaded', () => {
      const foot = document.createElement('div');
      foot.id = 'foot';
      foot.style.cssText = 'position:fixed;inset:130px 0 0 0;z-index:2147483647;background:#777';
      document.body.append(foot);
    });
  });
  try {
    await openPage(asked);
    await sleep(1_500);
    await shot(phone, 'covered');
    expect(await look(phone)).toEqual({ yes: false, no: true, end: false, window: false });
    await staysHeld(phone, 'something lies over the end');
  } finally {
    await phone.evaluate(() => {
      sessionStorage.setItem('foot', 'gone');
      document.querySelector('#foot')?.remove();
    });
  }
  await comesFree(phone);
  expect(await look(phone)).toEqual({ yes: true, no: true, end: true, window: false });
  await shot(phone, 'uncovered');
  await sayNo();
  await phone.setViewportSize({ width: 390, height: 660 });
});

test('in the Requests window the box of a long command is read to its end too; a short one comes free by itself', async () => {
  for (const [id, lines] of [
    ['window-long', 24],
    ['window-short', 1],
  ] as const) {
    await forgotten();
    await phone.goto(`${origin()}/ferrets`);
    await ask(id, LONG.slice(0, lines));
    const card = phone.locator('[data-requests-modal] [data-right-question]');
    await card.waitFor({ timeout: 60_000 });
    if (lines > 1) {
      await sleep(1_500);
      expect(await look(phone)).toEqual({ yes: false, no: true, end: false, window: true });
      await shot(phone, 'window-long');
      await staysHeld(phone, 'the box was not read to its end');
      // The box is a stop of the keyboard, and its keys scroll it.
      await tabTo('[data-requests-modal] [data-read-to-end]');
      await phone.keyboard.press('End');
      // The box stands half under the buttons: the way to its end is theirs.
      const way = phone.locator('[data-request-look]').filter({ visible: true }).last();
      if (await way.isVisible()) await way.click();
    }
    await comesFree(phone);
    expect(await look(phone), 'nothing covers the end').toEqual({ yes: true, no: true, end: true, window: true });
    await shot(phone, `${id}-free`);
    await sleep(800);
    await phone.locator('[data-right-question-answer="No"]').filter({ visible: true }).last().click();
    await card.waitFor({ state: 'detached', timeout: 30_000 });
  }
});

test('in the window no box hides only a line or two: it shows them, and where more is hidden the line over the buttons leads to the end', async () => {
  await forgotten();
  await phone.goto(`${origin()}/ferrets`);
  const card = phone.locator('[data-requests-modal] [data-right-question]');
  // The answers stand in the foot of the window, beside the card and not in it.
  const line = phone.locator('[data-requests-answers] button[data-right-question-gate]');
  let ledByLine = 0;
  for (const [width, height] of [
    [390, 660],
    [390, 844],
    [1280, 800],
  ] as const) {
    await phone.setViewportSize({ width, height });
    for (const lines of [2, 3, 4, 5, 9]) {
      await ask(`edge-${width}-${height}-${lines}`, LONG.slice(0, lines));
      await card.waitFor({ timeout: 60_000 });
      await sleep(2_000);
      /** What the box itself hides, and what the part of the window that scrolls around it hides. */
      const hides = await phone.locator('[data-requests-modal] [data-read-to-end]').evaluate(box => {
        let around = box.parentElement;
        while (around !== null && !/auto|scroll/u.test(getComputedStyle(around).overflowY))
          around = around.parentElement;
        return {
          box: box.scrollHeight - box.clientHeight,
          window: around === null ? 0 : around.scrollHeight - around.clientHeight,
        };
      });
      const { yes, end } = await look(phone);
      const wayStands = await line.isVisible();
      say(`edge: ${JSON.stringify({ width, height, lines, ...hides, free: yes, line: wayStands })}`);
      await shot(phone, `edge-${width}-${height}-${lines}`);
      expect(hides.box > 4 && hides.box <= 48, 'a box hides only a line or two').toBe(false);
      // The rule of the guard is as it was: free exactly where the end is in sight.
      expect(yes).toBe(end);
      if (wayStands) {
        const at = await line.evaluate(each => {
          const { left, width: wide, bottom } = each.getBoundingClientRect();
          return { x: left + wide / 2, y: bottom + 5 };
        });
        const below = await phone.evaluate(
          place => document.elementFromPoint(place.x, place.y)?.closest('[data-right-question-gate]') === null,
          at,
        );
        expect(below, 'the finger-room of the line does not lie over what stands below it').toBe(true);
        await line.click();
        await comesFree(phone);
        expect((await look(phone)).end, 'nothing covers the end').toBe(true);
        ledByLine += 1;
      }
      await sleep(800);
      await phone.locator('[data-right-question-answer="No"]').filter({ visible: true }).last().click();
      await card.waitFor({ state: 'detached', timeout: 30_000 });
    }
  }
  say(`edge: the line led to the end ${ledByLine} times`);
  expect(ledByLine).toBeGreaterThan(0);
  await phone.setViewportSize({ width: 390, height: 660 });
});

/** Every answer at the bottom of the question's own page: its words, and whether a press on it would count. */
const answers = (): Promise<{ readonly says: string; readonly free: boolean }[]> =>
  phone.evaluate(() =>
    [...document.querySelectorAll<HTMLButtonElement>('[data-ask-page] [data-answer]')].map(each => ({
      says: each.textContent?.trim() ?? '',
      free: !each.disabled,
    })),
  );
const stateOf = async (id: string): Promise<{ readonly state?: string }> =>
  JSON.parse((await world.adminCall('GET', `/v1/agenda/asks/${id}`)).text) as { state?: string };
/** How many answers the phone sent to the machine since the last `resetCounters`. */
const answersSent = (): number =>
  world.routeEntries().filter(({ route }) => route === 'POST /v1/ferrets/:ferretId/agenda').length;
/** Which answer lies where the finger lies, if any. */
const under = (at: { readonly x: number; readonly y: number }): Promise<string | null> =>
  phone.evaluate(
    place => document.elementFromPoint(place.x, place.y)?.closest('[data-answer]')?.textContent?.trim() ?? null,
    at,
  );

test('a permission and a long command with four answers: each yes waits for the end, one press is one answer, and the finger that led to the end lies on none', async () => {
  if (world.raiseAs === undefined) throw new Error('this world has no in-process daemon');
  const why = ['- Repository: `octo/garden`', '- Ferret: `Tal`', '', ...LONG].join('\n\n');
  const about = { kind: 'ferret', ref: TALK_FERRET } as const;
  const rows = [
    {
      id: await world.raiseAs(
        'create',
        {
          kind: 'permission',
          title: 'Spend $0.40 on a picture?',
          why,
          howToResolve: 'Approve to let the ferret make it, or reject to refuse.',
          about,
        },
        'ask-permission',
        'create.spend:garden-1',
      ),
      name: 'permission',
      yes: ['Spend $0.40'],
      press: 'Spend $0.40',
    },
    {
      id: await world.raiseAs(
        'git-accounts',
        {
          kind: 'choice',
          title: 'Tal wants to write in the garden book four',
          why,
          options: [
            { label: 'Allow once' },
            { label: 'No' },
            { label: 'For 1 hour', description: 'Also what comes later in the garden book in octo/garden.' },
            { label: 'For today', description: 'The same, until midnight on its computer.' },
          ],
          about,
        },
        'ask-four',
        'gh-ask:four:1',
      ),
      name: 'four',
      yes: ['Allow this command', 'For 1 hour', 'For today'],
      press: 'For 1 hour',
    },
  ];
  for (const { id, name, yes, press } of rows) {
    await forgotten();
    await openPage(id);
    await putOff();
    await phone.reload();
    await phone.locator('[data-ask-page] [data-answer]').first().waitFor({ timeout: 90_000 });
    await sleep(1_500);
    await shot(phone, `${name}-held`);
    const held = await answers();
    say(`${name}, untouched: ${JSON.stringify(held)}`);
    expect(held.filter(each => yes.includes(each.says))).toEqual(yes.map(says => ({ says, free: false })));
    expect(held.filter(each => !yes.includes(each.says)).every(each => each.free)).toBe(true);
    // The way to the end, by a finger; it stays where it was, and what comes under it is no answer.
    const way = await phone.locator('[data-read-first]').boundingBox();
    if (way === null) throw new Error('no line leads to the end');
    const finger = { x: way.x + way.width / 2, y: way.y + way.height / 2 };
    await phone.touchscreen.tap(finger.x, finger.y);
    for (
      let tries = 0;
      !(await answers()).filter(each => yes.includes(each.says)).every(each => each.free);
      tries += 1
    ) {
      expect(await under(finger)).toBeNull();
      if (tries > 50) {
        await shot(phone, `${name}-never-free`);
        throw new Error(`no yes came free: ${JSON.stringify(await answers())}`);
      }
      await sleep(100);
    }
    expect(await under(finger)).toBeNull();
    await shot(phone, `${name}-free`);
    expect((await stateOf(id)).state).toBe('open');
    await sleep(800);
    world.resetCounters();
    // Two quick presses are one answer.
    await phone.locator('[data-ask-page] [data-answer]').filter({ hasText: press }).first().dblclick();
    for (let tries = 0; (await stateOf(id)).state === 'open'; tries += 1) {
      if (tries > 40) {
        await shot(phone, `${name}-never-came`);
        const says = await phone.evaluate(() => document.querySelector('[data-ask-page]')?.textContent?.slice(-400));
        throw new Error(`the yes never came to the machine: ${says}`);
      }
      await sleep(500);
    }
    say(
      `${name}, sent: ${JSON.stringify(
        world
          .routeEntries()
          .filter(({ route }) => !route.startsWith('GET'))
          .map(({ route, status }) => [route, status]),
      )}`,
    );
    expect(answersSent()).toBe(1);
  }
});
