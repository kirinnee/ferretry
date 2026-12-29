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

interface Stood {
  /** The longest time (ms) without a break the last written line stood whole and uncovered on the screen, and whether the first one ever did. */
  readonly last: number;
  readonly first: boolean;
  /** The same two at the moment the first yes came free, and whether the whole text had room on the screen. */
  readonly free: { readonly last: number; readonly first: boolean; readonly fits: boolean } | null;
  /** Now: a yes is free, and the last line is not on the screen. */
  readonly blind: boolean;
}
/**
 * Looks at every frame, by itself and never by the part that holds the yes, at what a person has before their eyes. It begins BEFORE the text is drawn, else its
 * first moments are missing. `part` is where the request will stand: a place on the page, or the title of its card in the chat.
 */
const lookOn = (part: string): void => {
  const place = (): Element | undefined =>
    part.startsWith('[')
      ? (document.querySelector(part) ?? undefined)
      : [...document.querySelectorAll('[data-chat-request]')].find(card => card.textContent?.includes(part));
  let box = document.createElement('div') as HTMLElement;
  const signs = (): { first: DOMRect; last: DOMRect } | undefined => {
    const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walk.nextNode()) {
      const each = walk.currentNode as Text;
      if (each.data.trim() !== '' && each.parentElement?.closest('button, summary, [aria-hidden="true"]') === null)
        texts.push(each);
    }
    const signAt = (text: Text, at: number): DOMRect => {
      const sign = document.createRange();
      sign.setStart(text, at);
      sign.setEnd(text, at + 1);
      return sign.getBoundingClientRect();
    };
    const [first, last] = [texts[0], texts.at(-1)];
    if (first === undefined || last === undefined) return undefined;
    return {
      first: signAt(first, first.data.length - first.data.trimStart().length),
      last: signAt(last, last.data.trimEnd().length - 1),
    };
  };
  const around = (): HTMLElement[] => {
    const found: HTMLElement[] = [];
    for (let each: HTMLElement | null = box; each !== null && each !== document.body; each = each.parentElement)
      if (/auto|scroll|hidden|clip/u.test(getComputedStyle(each).overflowY)) found.push(each);
    return found;
  };
  const stands = (rect: DOMRect): boolean => {
    if (rect.height === 0 || rect.top < -1 || rect.bottom > innerHeight + 1) return false;
    for (const each of around()) {
      const edge = each.getBoundingClientRect();
      if (rect.top < edge.top - 1 || rect.bottom > edge.bottom + 1) return false;
    }
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && box.contains(hit);
  };
  const seen = {
    last: 0,
    first: false,
    drawn: 0,
    blind: false,
    free: null as null | { last: number; first: boolean; fits: boolean },
  };
  const page = window as unknown as { lines: typeof seen };
  page.lines = seen;
  let since: number | undefined;
  const each = (now: number): void => {
    if (page.lines !== seen) return;
    const there = place()?.querySelector<HTMLElement>('[data-read-to-end]') ?? undefined;
    if (there === undefined) {
      requestAnimationFrame(each);
      return;
    }
    if (there !== box) {
      // Drawn, or drawn anew: another text to look at, from its first frame.
      box = there;
      since = undefined;
      Object.assign(seen, { last: 0, first: false, free: null, drawn: seen.drawn + 1 });
    }
    const at = signs();
    since = at !== undefined && stands(at.last) ? (since ?? now) : undefined;
    seen.last = Math.round(Math.max(seen.last, since === undefined ? 0 : now - since));
    if (at !== undefined && stands(at.first)) seen.first = true;
    // Clearly room for all of it, also under a head that sticks: such a text nobody had to scroll through.
    const room = Math.min(
      innerHeight,
      ...around()
        .filter(one => one.scrollHeight > one.clientHeight + 4)
        .map(one => one.clientHeight),
    );
    const fits = at !== undefined && at.last.bottom - at.first.top + 130 < room;
    const isFree = [
      ...(place()?.querySelectorAll<HTMLButtonElement>(':is([data-answer], [data-right-question-answer])') ?? []),
    ].some(button => !button.disabled && button.textContent?.trim() !== 'No');
    seen.blind = isFree && since === undefined;
    if (isFree) seen.free ??= { last: seen.last, first: seen.first, fits };
    requestAnimationFrame(each);
  };
  requestAnimationFrame(each);
};
const stood = (): Promise<Stood> => phone.evaluate(() => (window as unknown as { lines: Stood }).lines);
/** A turn of the wheel, as a person scrolls: beside the card, so the part around it moves and not the box in it. */
/** The mouse in the middle of what scrolls around the text: a folded request at the top pushes the chat down, and a wheel over anything else moves nothing. */
const wheel = async (by: number, where: string): Promise<void> => {
  const at = await phone.evaluate(part => {
    let around = document.querySelector(`${part} [data-read-to-end]`)?.parentElement ?? null;
    while (
      around !== null &&
      !(/auto|scroll/u.test(getComputedStyle(around).overflowY) && around.scrollHeight > around.clientHeight + 1)
    )
      around = around.parentElement;
    const room = around?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
    return { x: room.left + 3, y: room.top + room.height / 2 };
  }, where);
  await phone.mouse.move(at.x, at.y);
  await phone.mouse.wheel(0, by);
  await sleep(500);
};
/** By hand: the box to its own end or start, and that end or start of the text to the middle of the room there is. */
const bring = async (where: string, which: 'first' | 'last'): Promise<void> => {
  for (let turns = 0; turns < 6; turns += 1) {
    const off = await phone.evaluate(
      ({ part, side }) => {
        const box = document.querySelector(`${part} [data-read-to-end]`) as HTMLElement;
        box.scrollTop = side === 'last' ? box.scrollHeight : 0;
        let around = box.parentElement;
        while (
          around !== null &&
          !(/auto|scroll/u.test(getComputedStyle(around).overflowY) && around.scrollHeight > around.clientHeight + 1)
        )
          around = around.parentElement;
        const room = around?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
        const at = box.getBoundingClientRect();
        return Math.round(
          side === 'last'
            ? at.bottom - 16 - (room.top + room.height * 0.6)
            : at.top + 16 - (room.top + room.height * 0.4),
        );
      },
      { part: where, side: which },
    );
    if (Math.abs(off) < 30) return;
    await wheel(off, where);
  }
};

/** The window comes by itself for a request whose card went out of sight; put off, the card under it is what is looked at. */
const underNoWindow = async (): Promise<void> => {
  const later = phone.locator('[data-requests-later]');
  if (!(await later.isVisible())) return;
  say('lines: the window came over it and is put off');
  await later.click();
  await sleep(900);
};

const ANSWERS = [
  { label: 'Allow once' },
  { label: 'No' },
  { label: 'For 1 hour', description: 'Also what comes later in the garden book in octo/garden.' },
  { label: 'For today', description: 'The same, until midnight on its computer.' },
] as const;
let nth = 0;
/** One request: untouched, after a throw to the bottom, after the way to the end. Says what was wrong. */
const answerNo = async (where: string): Promise<void> => {
  const no = phone
    .locator(`${where} :is([data-answer], [data-right-question-answer])`)
    .filter({ hasText: /^No$/u })
    .first();
  await underNoWindow();
  await no.scrollIntoViewIfNeeded();
  // A press on a button that has just moved is not sent, and the card says so: then once more, so that no request stays open for the next case.
  for (let tries = 0; tries < 3 && (await no.isVisible()); tries += 1) {
    await sleep(800);
    await no.click();
    await sleep(1_500);
  }
};
const readsRight = async (
  place: 'chat' | 'page',
  count: number,
  lines: number,
  /** On its own page: the room of what scrolls is made this much higher than the text, and the page is opened anew. */
  spare?: number,
): Promise<readonly string[]> => {
  if (world.raiseAs === undefined) throw new Error('this world has no in-process daemon');
  const wrong: string[] = [];
  nth += 1;
  const at = phone.viewportSize();
  const name = `${at?.width} ${place}, ${count} answers, ${lines} lines${spare === undefined ? '' : `, ${spare} to spare`}`;
  const long =
    spare === undefined
      ? ''
      : ', and in the other two books of the garden behind the house, which nobody has opened since the spring';
  const title = `garden book number ${String(nth).padStart(3, '0')}`;
  if (place === 'chat') await phone.evaluate(lookOn, title);
  const id = await world.raiseAs(
    'git-accounts',
    {
      kind: 'choice',
      title: `Tal wants to write in the ${title}${long}`,
      why: ['- Repository: `octo/garden`', '- Ferret: `Tal`', '', '```sh', ...LONG.slice(0, lines), '```'].join('\n'),
      options: ANSWERS.slice(0, count),
      about: { kind: 'ferret', ref: TALK_FERRET },
    },
    `lines-${nth}`,
    `gh-ask:lines-${nth}:1`,
  );
  const where = place === 'chat' ? `[data-chat-request="${id}"]` : '[data-ask-page]';
  if (place === 'page') {
    await forgotten();
    await openPage(id);
    await putOff();
    if (spare !== undefined && at !== null) {
      await sleep(1_500);
      const has = await phone.evaluate(part => {
        const box = document.querySelector(`${part} [data-read-to-end]`) as HTMLElement;
        let around = box.parentElement;
        while (around !== null && !/auto|scroll/u.test(getComputedStyle(around).overflowY))
          around = around.parentElement;
        return (around?.clientHeight ?? innerHeight) - box.getBoundingClientRect().height;
      }, where);
      await phone.setViewportSize({ width: at.width, height: Math.round(at.height - has + spare) });
      await forgotten();
      await openPage(id);
    }
  }
  await phone.locator(`${where} [data-read-to-end]`).first().waitFor({ timeout: 90_000 });
  const judge = async (when: string): Promise<void> => {
    const now = await stood();
    say(`lines: ${name}, ${when}: ${JSON.stringify(now)}`);
    await shot(phone, `lines-${nth}-${when}`);
    // A little less than the half second: the first look is not on a frame.
    if (now.free !== null && (now.free.last < 350 || !now.free.first))
      wrong.push(`${name}, ${when}: free with ${JSON.stringify(now.free)}`);
    // Nobody did anything yet, so what the page itself pushed out of sight is not read.
    if (when === 'untouched' && now.blind) wrong.push(`${name}: free by itself with its last line out of sight`);
  };
  await sleep(2_500);
  await judge('untouched');
  await underNoWindow();
  await wheel(20_000, where);
  await sleep(1_500);
  await underNoWindow();
  await judge('thrown');
  // No dead end: the way to the end where there is one, pressed as often as a person would; it must do. Without one, by hand.
  const way = phone.locator(`${where} :is([data-read-first], button[data-right-question-gate])`).first();
  let presses = 0;
  for (; presses < 3 && (await stood()).free === null && (await way.isVisible()); presses += 1) {
    await way.click();
    await sleep(2_000);
  }
  if (presses > 0) await judge(`led by ${presses}`);
  if ((await stood()).free === null) {
    if (presses > 0) wrong.push(`${name}: the way to the end was pressed ${presses} times and no yes came`);
    // Up to its first line, down to its last one; once more where the window came between.
    for (let tries = 0; tries < 2 && (await stood()).free === null; tries += 1) {
      await underNoWindow();
      await bring(where, 'first');
      await sleep(900);
      await underNoWindow();
      await bring(where, 'last');
      await sleep(1_500);
    }
    await judge('by hand');
  }
  if ((await stood()).free === null) wrong.push(`${name}: a dead end, no yes comes free`);
  await answerNo(where);
  if (at !== null) await phone.setViewportSize(at);
  return wrong;
};

/** Where the chat around that request stands. */
const chatAt = (where: string): Promise<number> =>
  phone.evaluate(part => {
    let around = document.querySelector(part)?.parentElement ?? null;
    while (around !== null && !/auto|scroll/u.test(getComputedStyle(around).overflowY)) around = around.parentElement;
    return Math.round(around?.scrollTop ?? -1);
  }, where);

test('in the chat the line over the buttons leads to the first line, then to the end, by Enter alone and by a press, and the chat stays where it led', async () => {
  if (world.raiseAs === undefined) throw new Error('this world has no in-process daemon');
  await phone.setViewportSize({ width: 390, height: 660 });
  await forgotten();
  await phone.goto(`${origin()}/ferrets/${TALK_FERRET}/chat`);
  await sleep(6_000);
  // With two answers the first line stands so near the chat's end that the chat could take the way for a reader who came back.
  for (const [count, lines, by] of [
    [4, 2, 'Enter'],
    [4, 24, 'Enter'],
    [2, 2, 'Enter'],
    [2, 24, 'Enter'],
    [2, 2, 'press'],
    [2, 24, 'press'],
  ] as const) {
    nth += 1;
    const title = `garden book number ${String(nth).padStart(3, '0')}`;
    await phone.evaluate(lookOn, title);
    const id = await world.raiseAs(
      'git-accounts',
      {
        kind: 'choice',
        title: `Tal wants to write in the ${title}`,
        why: ['- Repository: `octo/garden`', '- Ferret: `Tal`', '', '```sh', ...LONG.slice(0, lines), '```'].join('\n'),
        options: ANSWERS.slice(0, count),
        about: { kind: 'ferret', ref: TALK_FERRET },
      },
      `lines-${nth}`,
      `gh-ask:lines-${nth}:1`,
    );
    const where = `[data-chat-request="${id}"]`;
    await phone.locator(`${where} [data-read-to-end]`).first().waitFor({ timeout: 90_000 });
    await sleep(2_500);
    await underNoWindow();
    expect((await stood()).free).toBeNull();
    const way = phone.locator(`${where} button[data-right-question-gate]`);
    let presses = 0;
    for (; presses < 4 && (await stood()).free === null; presses += 1) {
      if (by === 'press') await way.click();
      else {
        await way.focus();
        await phone.keyboard.press('Enter');
      }
      await sleep(250);
      const led = await chatAt(where);
      await sleep(1_750);
      say(
        `way: ${count} answers, ${lines} lines, ${by} ${presses + 1}: ${JSON.stringify([led, await chatAt(where), await stood()])}`,
      );
      expect(await chatAt(where)).toBe(led);
    }
    await shot(phone, `way-${count}-${lines}-${by}`);
    expect((await stood()).free).toMatchObject({ first: true });
    expect(presses).toBeLessThanOrEqual(2);
    // It stays: the line is gone from over the buttons, the chat changed its size, and the last line still stands there.
    await sleep(1_500);
    expect((await stood()).blind).toBe(false);
    await answerNo(where);
  }
});

/** A row of many cases waits a minute before each page (the relay lets so many in): on a full server that is more than the file's ten minutes. */
const MANY_CASES_MS = 1_500_000;

/** On its own page the look begins with the document itself. */
const lookFromTheStart = async (): Promise<void> => {
  await phone.addInitScript({ content: `(${lookOn.toString()})('[data-ask-page]')` });
};

test(
  'in the chat no yes is free before the lines themselves stood on the screen, whatever stands under them; once they did, it is',
  async () => {
    const wrong: string[] = [];
    for (const [width, height] of [
      [390, 660],
      [1280, 800],
    ] as const) {
      await phone.setViewportSize({ width, height });
      await forgotten();
      await phone.goto(`${origin()}/ferrets/${TALK_FERRET}/chat`);
      await sleep(6_000);
      for (const [count, lines] of [
        [4, 1],
        [4, 2],
        [4, 4],
        [4, 24],
        [3, 2],
        [2, 2],
        [2, 24],
      ] as const)
        wrong.push(...(await readsRight('chat', count, lines)));
    }
    await phone.setViewportSize({ width: 390, height: 660 });
    expect(wrong).toEqual([]);
  },
  MANY_CASES_MS,
);

test(
  'on its own page the same',
  async () => {
    await lookFromTheStart();
    const wrong: string[] = [];
    // The wide screen lays this page out twice, and the text slides then.
    await phone.setViewportSize({ width: 1280, height: 800 });
    for (const count of [2, 4]) wrong.push(...(await readsRight('page', count, 24)));
    await phone.setViewportSize({ width: 390, height: 660 });
    for (const [count, lines] of [
      [4, 2],
      [4, 24],
      [2, 24],
    ] as const)
      wrong.push(...(await readsRight('page', count, lines)));
    expect(wrong).toEqual([]);
  },
  MANY_CASES_MS,
);

test(
  'on its own page a text that only just has room there under a high head is no dead end',
  async () => {
    await lookFromTheStart();
    const wrong: string[] = [];
    await phone.setViewportSize({ width: 390, height: 660 });
    for (const [count, lines, spare] of [
      [4, 6, 30],
      [4, 6, 50],
      [2, 6, 60],
      [4, 6, 70],
      [4, 6, 110],
    ] as const)
      wrong.push(...(await readsRight('page', count, lines, spare)));
    expect(wrong).toEqual([]);
  },
  MANY_CASES_MS,
);

test(
  'three answers on a low screen, a folded part under the text: one press on the way is enough, by Tab and Enter alone and by a finger',
  async () => {
    if (world.raiseAs === undefined) throw new Error('this world has no in-process daemon');
    const page = '[data-ask-page]';
    await phone.setViewportSize({ width: 390, height: 660 });
    const wrong: string[] = [];
    let round = 0;
    for (const [by, more] of [
      ['Tab', ''],
      ['finger', ''],
      ['Tab', ', and in the other two books of the garden behind the house, which nobody has opened since the spring'],
    ] as const) {
      round += 1;
      await phone.goto('about:blank');
      await forgotten();
      const id = await world.raiseAs(
        'git-accounts',
        {
          kind: 'choice',
          title: `Tal wants to write in the garden book${more}`,
          why: ['- In `octo/garden`, as `@octo`', '', '```', ...LONG.slice(0, 2), '```'].join('\n'),
          tabs: [{ name: 'More about this', body: '- Ferret: `Tal`' }],
          options: [
            { label: 'Allow once' },
            { label: 'No' },
            { label: 'For 1 hour', description: 'All of octo/garden' },
          ],
          about: { kind: 'ferret', ref: TALK_FERRET },
        },
        `three-${round}`,
        `gh-ask:three-${round}:1`,
      );
      // By its address it stands over the chat of its ferret, as it does when it is opened there.
      await openPage(id);
      await sleep(2_500);
      const isFree = (): Promise<boolean> =>
        phone.evaluate(
          part => document.querySelector<HTMLButtonElement>(`${part} [data-answer]`)?.disabled === false,
          page,
        );
      const scrolled = (): Promise<number | undefined> =>
        phone.evaluate(part => document.querySelector(`${part} .fy-ask-sheet`)?.scrollTop, page);
      expect(await phone.locator('.fy-overlay--over-chat').count(), 'it stands over the chat').toBe(1);
      const places = [await scrolled()];
      let presses = 0;
      for (; presses < 3 && !(await isFree()); presses += 1) {
        // Tab stops at the folded part on its way, and the browser brings that into sight: the first line goes away, and Enter comes at once.
        if (by === 'Tab') {
          await tabTo(`${page} [data-read-first]`);
          places.push(await scrolled());
          await phone.keyboard.press('Enter');
        } else await phone.locator(`${page} [data-read-first]`).click();
        await sleep(2_000);
        places.push(await scrolled());
      }
      const free = await isFree();
      say(
        `three: ${by}, title of ${more.length + 37}: pressed ${presses}, free ${free}, the page at ${places.join(', ')}`,
      );
      await shot(phone, `three-${round}`);
      if (!free || presses > 1) wrong.push(`${by}: ${presses} presses, free ${free}`);
      await sayNo();
    }
    expect(wrong).toEqual([]);
  },
  MANY_CASES_MS,
);

/** Holds the question's own page where a text stands whose first line nobody has seen; covered until then, so no look of the guard finds that line before. */
const movedDown = async (): Promise<void> => {
  await phone.addInitScript(() => {
    if (location.protocol === 'about:' || sessionStorage.getItem('moved-down') !== 'yes') return;
    const cover = document.createElement('div');
    cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#777';
    document.addEventListener('DOMContentLoaded', () => document.body.append(cover));
    let since: number | undefined;
    const each = (now: number): void => {
      const sheet = document.querySelector('[data-ask-page] .fy-ask-sheet');
      if (sheet?.querySelector('[data-read-to-end]')) {
        since ??= now;
        sheet.scrollTop = 999;
        if (now - since > 2_000) {
          cover.remove();
          return;
        }
      }
      requestAnimationFrame(each);
    };
    requestAnimationFrame(each);
  });
};
/** Presses `way` by the page's own clock until a yes is free, fourteen times at most; a way that is not drawn is not pressed. */
const pressedEvery = (ms: number, place: string, way: string): Promise<{ presses: number; free: boolean }> =>
  phone.evaluate(
    async ([where, what, pace]) => {
      const free = (): boolean =>
        [
          ...document.querySelectorAll<HTMLButtonElement>(`${where} :is([data-answer], [data-right-question-answer])`),
        ].some(button => !button.disabled && button.textContent?.trim() !== 'No');
      let presses = 0;
      for (let turn = 0; turn < 14 && !free(); turn += 1) {
        const line = document.querySelector<HTMLElement>(`${where} ${what}`);
        if (line !== null) {
          line.click();
          presses += 1;
        }
        const until = performance.now() + pace;
        while (performance.now() < until && !free()) await new Promise(done => setTimeout(done, 10));
      }
      return { presses, free: free() };
    },
    [place, way, ms] as const,
  );
/** The same with the mouse: a chat lets go of its end for a person's press alone. Pressed only while the way itself lies under the point. */
const pressedByMouse = async (ms: number, place: string, way: string): Promise<{ presses: number; free: boolean }> => {
  const looked = (): Promise<{ free: boolean; at?: { x: number; y: number } }> =>
    phone.evaluate(
      ([where, what]) => {
        const free = [
          ...document.querySelectorAll<HTMLButtonElement>(`${where} :is([data-answer], [data-right-question-answer])`),
        ].some(button => !button.disabled && button.textContent?.trim() !== 'No');
        const line = document.querySelector<HTMLElement>(`${where} ${what}`);
        if (line === null) return { free };
        const { left, top, width, height } = line.getBoundingClientRect();
        const at = { x: left + width / 2, y: top + height / 2 };
        const hit = document.elementFromPoint(at.x, at.y);
        return hit !== null && line.contains(hit) ? { free, at } : { free };
      },
      [place, way] as const,
    );
  let presses = 0;
  for (let turn = 0; turn < 14; turn += 1) {
    const began = Date.now();
    const { free, at } = await looked();
    if (free) return { presses, free };
    if (at !== undefined) {
      await phone.mouse.click(at.x, at.y);
      presses += 1;
    }
    await sleep(Math.max(0, ms - (Date.now() - began)));
  }
  return { presses, free: (await looked()).free };
};

test(
  'the way pressed again and again never goes round: on the own page and in the chat, at any pace, and by a finger',
  async () => {
    if (world.raiseAs === undefined) throw new Error('this world has no in-process daemon');
    const page = '[data-ask-page]';
    await phone.setViewportSize({ width: 390, height: 660 });
    await movedDown();
    const wrong: string[] = [];
    const raised = async (name: string, lines: number, answers: number): Promise<string> =>
      (await world.raiseAs?.(
        'git-accounts',
        {
          kind: 'choice',
          title: 'Tal wants to write in the garden book',
          why: ['- Repository: `octo/garden`', '', '```sh', ...LONG.slice(0, lines), '```'].join('\n'),
          options: ANSWERS.slice(0, answers),
          about: { kind: 'ferret', ref: TALK_FERRET },
        },
        name,
        `gh-ask:${name}:1`,
      )) ?? '';
    for (const pace of [300, 500, 700, 'finger'] as const) {
      await phone.evaluate(() => sessionStorage.setItem('moved-down', 'yes'));
      await phone.goto('about:blank');
      await forgotten();
      await openPage(await raised(`round-page-${pace}`, 2, 3));
      await sleep(4_000);
      expect((await look(phone)).yes, 'nobody has seen the first line').toBe(false);
      if (pace === 'finger') {
        const way = phone.locator(`${page} [data-read-first]`);
        await way.tap();
        await sleep(1_000);
        await way.tap();
        await comesFree(phone);
        say('round: own page, two taps, free');
      } else {
        const told = await pressedEvery(pace, page, '[data-read-first]');
        say(`round: own page, every ${pace} ms: ${JSON.stringify(told)}`);
        if (!told.free || told.presses < 1 || told.presses > 4)
          wrong.push(`own page, ${pace}: ${JSON.stringify(told)}`);
      }
      await phone.evaluate(() => sessionStorage.setItem('moved-down', 'no'));
      await sayNo();
    }
    await forgotten();
    await phone.goto(`${origin()}/ferrets/${TALK_FERRET}/chat`);
    await sleep(6_000);
    // Each box in the chat stands at its end from its first frame on, for a second and a half: scrolled there before anybody can have read its first line.
    await phone.evaluate(() => {
      const since = new WeakMap<Element, number>();
      const each = (now: number): void => {
        for (const box of document.querySelectorAll('[data-chat-request] [data-read-to-end]')) {
          if (!since.has(box)) since.set(box, now);
          if (now - (since.get(box) ?? 0) < 1_500) box.scrollTop = box.scrollHeight;
        }
        requestAnimationFrame(each);
      };
      requestAnimationFrame(each);
    });
    for (const [answers, lines] of [
      [2, 24],
      [4, 24],
      [4, 2],
    ] as const)
      for (const pace of [300, 500, 700] as const) {
        const where = `[data-chat-request="${await raised(`round-chat-${answers}-${lines}-${pace}`, lines, answers)}"]`;
        await phone.locator(`${where} [data-read-to-end]`).first().waitFor({ timeout: 90_000 });
        await sleep(2_500);
        await underNoWindow();
        const told = await pressedByMouse(pace, where, 'button[data-right-question-gate]');
        say(`round: chat, ${answers} answers, ${lines} lines, every ${pace} ms: ${JSON.stringify(told)}`);
        if (!told.free || told.presses < 1 || told.presses > 4)
          wrong.push(`chat, ${answers}, ${lines}, ${pace}: ${JSON.stringify(told)}`);
        await sleep(800);
        await answerNo(where);
      }
    expect(wrong).toEqual([]);
  },
  MANY_CASES_MS,
);
