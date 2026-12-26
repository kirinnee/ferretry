/** THROWAWAY: the trial join of the Agenda: an answer pressed over the chat, in the real app over the real daemon. Made-up words only. */
import { afterAll, beforeAll, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR as string;
let world: World;
let page: Page;
let context: BrowserContext;
type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) => (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);
const say = (...words: unknown[]) => console.log('WALK', ...words.map(w => (typeof w === 'string' ? w : JSON.stringify(w))));
const sleep = (ms: number) => page.waitForTimeout(ms);

const item = (over: Record<string, unknown>) => ({
  title: 'Colour for the garden door', type: 'choice', about: 'You asked: which colour for the door?',
  where: 'The door is sanded and dry.', need: 'Pick a colour.', tabs: 'not-needed',
  options: [{ label: 'Green', detail: 'It matches the hedge.' }, { label: 'Blue', detail: 'It matches the gate.' }],
  recommended: 'Green', why: 'It matches the hedge.', after: 'I paint it today.', ...over,
});
const got = (title: string, where: string) => ({ title, type: 'got-it', about: 'You said: green, but only the outside.', where, need: 'Press Got it.', tabs: 'not-needed', after: 'Nothing more.' });
const read = async (id: string) => JSON.parse((await asTalk('GET', `/v1/agendas/${id}`)).text) as { etag: string; state: string; waiting: string; topic: string; agenda: { rounds: { reply?: unknown }[] } };
const state = async (id: string) => { const r = await read(id); return { state: r.state, waiting: r.waiting, replies: r.agenda.rounds.map(x => x.reply ?? null) }; };
const raise = async (body: Record<string, unknown>) => {
  const made = await asTalk('POST', '/v1/agendas', { item: body });
  say('raise', made.status, made.text.slice(0, 300));
  if (made.status !== 200) throw new Error('not raised');
  return (JSON.parse(made.text) as { id: string }).id;
};
const put = async (id: string, body: Record<string, unknown>) => {
  const { etag, topic } = await read(id);
  const done = await asTalk('PUT', `/v1/agendas/${id}`, { etag, item: { ...body, ...(topic === id ? {} : { topic }) } });
  say('put', done.status, done.text.slice(0, 260));
};
const shot = async (name: string) => {
  for (const [w, h] of [[390, 844], [1280, 900]] as const)
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.emulateMedia({ colorScheme: scheme });
      await sleep(900);
      await page.screenshot({ path: `${shots}/${name}-${w}-${scheme}.jpg`, type: 'jpeg', quality: 80 });
    }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light' });
};
const clean = async () => {
  for (const name of ['Not now', 'Dismiss', 'Close notice']) {
    const b = page.getByRole('button', { name }).first();
    if ((await b.count()) > 0 && (await b.isVisible())) { await b.click().catch(() => undefined); await sleep(400); }
  }
  await page.evaluate(() => {
    const heading = [...document.querySelectorAll('*')].find(n => n.children.length === 0 && n.textContent === 'Name this machine');
    let card: Element | null = heading ?? null;
    while (card?.parentElement && !card.querySelector('button')) card = card.parentElement;
    card?.remove();
  });
};
const base = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;
const words = async (sel: string) => (await page.locator(sel).allInnerTexts()).map(t => t.replace(/\s+/gu, ' ').trim());

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string };
  await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: hostFile.etag });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(f => { window.location.hash = f; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 240_000, polling: 500 });
});
afterAll(async () => { await world?.stop(); });
/** Why a chat cannot be read, said once at the start. */
const rowsSaid = async () => {
  const file = world.talk?.transcript.file() ?? '';
  world.talk?.transcript.append(['The garden gate is open.']);
  for (let i = 0; i < 12; i += 1) {
    const got = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/conversation-rows`);
    if (got.text.includes('garden gate') || i === 11) { say('ROWS', i, got.status, got.text.slice(0, 260)); break; }
    await sleep(1_000);
  }
  const ls = Bun.spawnSync(['sh', '-c', 'ls -la "$1"; head -c 700 "$2"; echo; cat "$3"', 'sh', file.slice(0, file.lastIndexOf('/')), file, file.replace(/projects\/.*$/u, 'conversation.json')]);
  say('ROWS files', ls.stdout.toString().slice(0, 1_300));
};


/** With the overlay the item lies over the chat; without it the item is a page of its own. */
const OV = process.env.FY_WALK_PLAIN === '1' ? '' : '[data-overlay-screen] ';
const BOX = OV + '[data-ask-reply] [contenteditable="true"]';
const CHAT_BOX = '[data-slot="main"] [contenteditable="true"]';
const chat = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${TALK_FERRET}/chat`;
const where = () => new URL(page.url()).pathname.replace(world.daemonId, 'M') + new URL(page.url()).search;
const steps = async () => await page.evaluate(() => window.history.length);
const place = async () => await page.evaluate(() => { const t = document.querySelector('.fy-transcript'); return t === null ? null : Math.round(t.scrollTop); });
const over = async () => (await page.locator('[data-overlay-screen]').count()) > 0;
const pic = async (name: string) => { await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 80 }); };
const cards = async () => await page.evaluate(() => ({
  cards: [...document.querySelectorAll('[data-slot="main"] [data-agenda-message]')].map(n => (n.textContent ?? '').replace(/\s+/gu, ' ').slice(0, 90)),
  plain: [...document.querySelectorAll('[data-slot="main"] .fy-message')].filter(n => /answered \^A\d+/u.test(n.textContent ?? '') && n.querySelector('[data-agenda-message]') === null).length,
}));
/** Presses and tells, from inside the page: when the item was gone, and what stood there in that very frame. */
const press = async (selector: string, id: string) => {
  await page.evaluate(pressed => {
    const probe = { at: 0, gone: 0, then: '', most: 0 };
    (window as unknown as { probe: typeof probe }).probe = probe;
    document.addEventListener('click', () => {
      probe.at = performance.now();
      const look = (): void => {
        const items = [...document.querySelectorAll('[data-ask-page]')];
        probe.most = Math.max(probe.most, items.length);
        if (items.some(n => n.getAttribute('data-ask') === pressed)) requestAnimationFrame(look);
        else { probe.gone = performance.now(); probe.then = items[0]?.getAttribute('data-ask') ?? (document.querySelector('[data-overlay-screen]') === null ? 'the chat' : 'the overlay with no item'); }
      };
      requestAnimationFrame(look);
    }, { capture: true, once: true });
  }, id);
  await page.locator(selector).first().click();
  await page.waitForFunction(() => (window as unknown as { probe: { gone: number } }).probe.gone > 0, null, { timeout: 30_000 }).catch(() => undefined);
  return await page.evaluate(() => { const p = (window as unknown as { probe: { at: number; gone: number; then: string; most: number } }).probe; return { ms: Math.round(p.gone - p.at), then: p.then, most: p.most }; });
};

const SETS = {
  390: [['Colour for the garden door', 'Green', 'Blue'], ['Seeds under the kitchen window', 'Lavender', 'Mint']],
  1280: [['Roof of the bird house', 'Slate', 'Straw'], ['Supper on the long table', 'Soup', 'Bread']],
} as const;
for (const [width, height] of [[390, 844], [1280, 900]] as const)
  test(`an answer over the chat, at ${width}`, async () => {
    void context;
    await rowsSaid();
    const tell = (...w: unknown[]) => say(width, ...w);
    await page.setViewportSize({ width, height });
    if (width === 390) world.talk?.transcript.append(Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the garden diary. The hedge is cut, the path is swept and the pond is clear.`));
    const ids: string[] = [];
    for (const [title, a, b] of SETS[width]) ids.push(await raise(item({ newTopic: `${title}, the plan`, title, need: 'Pick one.', options: [{ label: a, detail: 'It fits.' }, { label: b, detail: 'It is cheaper.' }], recommended: a, why: 'It fits.' })));
    const [first, second] = ids as [string, string];
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`);
    await sleep(3_000);
    await clean();
    // Into the chat by a link of the app, so Back has a page to lead to.
    await page.evaluate(to => { const a = document.createElement('a'); a.href = to; a.textContent = 'x'; a.id = 'zz-go'; a.style.cssText = 'position:fixed;top:0;left:0;z-index:99999'; document.body.append(a); }, new URL(chat()).pathname);
    await page.locator('#zz-go').click();
    await page.evaluate(() => document.getElementById('zz-go')?.remove());
    await page.locator('button[data-agenda-line]').first().waitFor({ timeout: 90_000 });
    await sleep(3_000);
    await clean();
    await page.locator(CHAT_BOX).first().click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('Half a thought', { delay: 20 });
    // Scrolled up as a person does: the chat takes only a real wheel for "stay here".
    const at = await page.locator('.fy-transcript').first().boundingBox();
    await page.mouse.move((at?.x ?? 0) + (at?.width ?? 0) / 2, (at?.y ?? 0) + (at?.height ?? 0) / 2);
    for (let i = 0; i < 5; i += 1) { await page.mouse.wheel(0, -100); await sleep(120); }
    await sleep(800);
    tell('the chat before', { at: await place(), steps: await steps(), where: where() }, 'issue', (await words('[data-slot="main"]')).join(' ').includes('no replies can be read'));
    await page.locator('button[data-agenda-line]').first().click();
    await sleep(900);
    tell('the list', (await words('[data-agenda-drawer]')).join(' | ').slice(0, 400));
    await pic(`1-list-${width}`);
    await page.locator(`[data-agenda-drawer] [data-ask="${first}"] button`).first().click();
    await page.locator(`${OV}[data-ask-page][data-ask="${first}"]`).waitFor({ timeout: 30_000 }).catch(() => undefined);
    await sleep(2_500);
    tell('opened', { over: await over(), where: where(), steps: await steps(), chatBelow: await place(), listStillOpen: await page.locator('[data-agenda-drawer]').count() }, 'labels', await page.locator(`${OV}[data-ask-page] button[aria-label]`).evaluateAll(all => all.map(n => n.getAttribute('aria-label')).slice(0, 12)));
    await pic(`2-item-${width}`);
    // Escape while typing: the suggestions go first, the item and the words stay.
    await page.locator(BOX).first().click();
    await page.keyboard.type('Ask @', { delay: 60 });
    await sleep(1_200);
    const rows = page.getByText('type @ again for agents');
    tell('suggestions', await rows.count());
    await pic(`3-suggestions-${width}`);
    await page.keyboard.press('Escape');
    await sleep(700);
    tell('after Escape', { suggestions: await rows.count(), over: await over(), typed: (await over()) || OV === '' ? await page.locator(BOX).first().innerText() : 'the item is gone' });
    if (OV !== '' && !(await over())) {
      await page.locator('button[data-agenda-line]').first().click();
      await sleep(700);
      await page.locator(`[data-agenda-drawer] [data-ask="${first}"] button`).first().click();
      await sleep(2_500);
    }
    await page.locator(BOX).first().click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await sleep(500);
    tell('pressed the first', await press(`${OV}[data-ask-page] button:has-text("${SETS[width][0][1]}")`, first), 'the second is', second);
    await pic(`4-next-${width}`);
    await sleep(2_500);
    tell('the next', { over: await over(), where: where(), steps: await steps() });
    await pic(`5-next-settled-${width}`);
    // From the press on: every change of what the chat shows of the two answers.
    await page.evaluate(() => {
      const line: { ms: number; cards: string[]; plain: string[] }[] = [];
      (window as unknown as { zzLine: typeof line }).zzLine = line;
      const from = performance.now();
      const look = (): void => {
        const ids = (n: Element) => [...(n.textContent ?? '').matchAll(/\^A\d+/gu)].map(m => m[0]).join('+');
        const cards = [...document.querySelectorAll('[data-slot="main"] [data-agenda-message]')].map(ids);
        const plain = [...document.querySelectorAll('[data-slot="main"] .fy-message')].filter(n => /answered \^A\d+/u.test(n.textContent ?? '') && n.querySelector('[data-agenda-message]') === null).map(ids);
        const last = line.at(-1);
        if (last === undefined || JSON.stringify([last.cards, last.plain]) !== JSON.stringify([cards, plain])) line.push({ ms: Math.round(performance.now() - from), cards, plain });
        if (performance.now() - from < 20_000) requestAnimationFrame(look);
      };
      look();
    });
    tell('the chat below before the last press', await place());
    tell('pressed the last', await press(`${OV}[data-ask-page] button:has-text("${SETS[width][1][1]}")`, second));
    await pic(`6-chat-at-once-${width}`);
    const most = { cards: 0, plain: 0 };
    let last = await cards();
    for (let i = 0; i < 120; i += 1) {
      last = await cards();
      for (const title of SETS[width].map(set => set[0])) most.cards = Math.max(most.cards, last.cards.filter(text => text.includes(title)).length);
      most.plain = Math.max(most.plain, last.plain);
      await sleep(100);
    }
    tell('the chat after', { over: await over(), where: where(), steps: await steps(), at: await place(), draft: (await words(CHAT_BOX))[0], chip: await words('button[data-agenda-line]') });
    tell('answers in the chat over time', await page.evaluate(() => (window as unknown as { zzLine: unknown }).zzLine));
    tell('cards', last, 'most of one item at once', most, 'stored', await state(first), await state(second));
    await pic(`7-chat-after-${width}`);
    await page.evaluate(() => { const t = document.querySelector('.fy-transcript'); if (t !== null) t.scrollTop = t.scrollHeight; });
    await sleep(900);
    await pic(`8-chat-end-${width}`);
    await page.goBack();
    await sleep(1_500);
    tell('Back leads to', where(), 'over', await over());
    await page.goForward();
    await sleep(1_500);
    tell('Forward leads to', where(), 'over', await over());
    if (world.talk !== undefined) tell('transcript', (await Bun.file(world.talk.transcript.file()).text()).split('\n').filter(l => l.includes('"type":"user"')).map(l => l.slice(-190)));
  });
