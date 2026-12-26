import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
setDefaultTimeout(900_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR;
let world: World;
let page: Page;
let context: BrowserContext;
type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) =>
  (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);
const sleep = (ms: number) => page.waitForTimeout(ms);
const itemUrl = (id: string) =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${encodeURIComponent(TALK_FERRET)}/${encodeURIComponent(id)}`;
beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as {
    etag: string;
  };
  await world.adminCall('PUT', '/v1/config/file', {
    path: 'host.yaml',
    text: 'name: Garden computer\n',
    etag: hostFile.etag,
  });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
});
afterAll(async () => {
  await world?.stop();
});


const ok = async (method: string, path: string, body?: unknown) => {
  const got = await asTalk(method, path, body);
  if (got.status !== 200) throw new Error(method + ' ' + path + ' ' + got.status + ' ' + got.text.slice(0, 400));
  return JSON.parse(got.text) as Record<string, any>;
};
const item = (title: string, type: string, extra: Record<string, unknown>) => ({
  newTopic: title, title, type,
  about: 'The street party is on the first Saturday of May. Forty neighbours said they will come, and the street is closed to cars from noon.',
  where: 'The tables and the lamps are ready. The band has said yes. Only the last small things are open.',
  need: 'Read this once.', tabs: 'not-needed', after: 'Nothing more.', ...extra,
});

const PREMISE = `The street party is on the first Saturday of May, and rain is possible. Forty neighbours said they will come. The street is closed to cars from noon, so everything heavy has to arrive before that. The baker brings the bread at ten, the band sets up at noon, and the lamps go on at dusk. Every house on the street has a note with the times. What is missing is a place to go if it rains before noon.`;
const CONTEXT = `Last year it rained at eleven and half of the food was lost. The school hall was free, but nobody had asked for the key.`;
const WHERE = `The tables and the lamps are ready.

| What | Who brings it | How many | When it arrives |
| --- | --- | --- | --- |
| Tables | The school | 12 | Friday, 4 PM |
| Lamps | Mina | 20 | Saturday, 9 AM |
| Bread | The bakery by the bridge | 60 | Saturday, 10 AM |`;
const OPTIONS = [{ id: 'hall', label: 'Use the school hall', detail: 'Room for sixty people.' }, { id: 'week', label: 'Move it a week', detail: 'The band is free then too.' }];
const say = async (name: string) => console.log('PRESS ' + name + ' ' + JSON.stringify(await page.evaluate(() => {
  const at = (e: Element) => { const b = e.getBoundingClientRect(); return Math.round(b.left) + ',' + Math.round(b.top) + ' w' + Math.round(b.width); };
  const from = document.querySelector('[data-ask-page]')!.getBoundingClientRect().top;
  const words = document.querySelector('.fy-ask-sheet .fy-ask-part__text p, .fy-ask-sheet .fy-ask-need p');
  const reply = document.querySelector('[data-ask-reply]')?.getBoundingClientRect().top ?? innerHeight;
  return { head: Math.round((document.querySelector('.fy-ask-head')?.getBoundingClientRect().bottom ?? 0) - from), firstWords: Math.round((words?.getBoundingClientRect().top ?? 0) - from),
    allAnswers: (document.querySelector('.fy-ask-page__answers')?.getBoundingClientRect().bottom ?? 9999) <= reply,
    chip: document.querySelector('.fy-about-ask')?.checkVisibility() ?? null, status: document.querySelector('[data-ask-reply] .fy-composer-status-chrome')?.checkVisibility() ?? null,
    edge: [words, document.querySelector('.fy-ask-need')].map(e => Math.round(e?.getBoundingClientRect().right ?? 0)), title: Math.round(document.querySelector('.fy-ask-head__words, .fy-ask-head__title')!.getBoundingClientRect().left), then: Math.round(document.querySelector('[data-agenda-after]')?.getBoundingClientRect().top ?? 0),
    row: (() => { const row = document.querySelector('.fy-ask-reply .fy-composer-actions') as HTMLElement | null; if (!row) return null; const b = row.getBoundingClientRect(); const kids = [...row.querySelectorAll('button, .fy-composer-quota, .fy-context-ring')].map(e => ({ t: (e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 24), top: Math.round(e.getBoundingClientRect().top), r: Math.round(e.getBoundingClientRect().right), cut: (e as HTMLElement).scrollWidth > (e as HTMLElement).clientWidth + 1 })).filter(k => k.r > 0); return { h: Math.round(b.height), over: row.scrollWidth > row.clientWidth, bottom: Math.round(b.bottom), kids }; })(),
    page: at(document.querySelector('[data-ask-page]')!), side: document.documentElement.scrollWidth <= innerWidth,
    parts: [...document.querySelectorAll('.fy-ask-sheet h1, .fy-ask-sheet h2, .fy-ask-page__answers')].map(e => (e.matches('.fy-ask-page__answers') ? 'ANSWERS' : e.textContent) + ' ' + at(e)) };
})));

type Look = 'paint-dark' | 'paint-light' | 'plain-dark' | 'plain-light';
/** The person's SAVED look (and conversation width), as Settings writes it; the page is then loaded again. */
const wear = async (look: Look, wide?: string) => {
  const [style, mode] = look.split('-') as [string, string];
  await page.evaluate(([style, mode, wide]) => {
    localStorage.setItem('fy:app:theme', JSON.stringify({ format: 1, value: style === 'paint' ? { style: 'paint', palette: 'watercolour', mode } : { style: 'studio', palette: 'studio', mode } }));
    const held = JSON.parse(localStorage.getItem('fy:app:controls') ?? '{"format":1,"device":{},"scopes":{}}');
    held.device ??= {}; if (wide) held.device.conversationWidth = wide; else delete held.device.conversationWidth;
    localStorage.setItem('fy:app:controls', JSON.stringify(held));
  }, [style, mode, wide ?? ''] as const);
};
/** The scene proves its look itself: the style in force, the painted ground, and the MEASURED colour of an empty piece of it. */
const prove = async (look: Look) => {
  const size = page.viewportSize()!;
  const png = await page.screenshot({ type: 'png', clip: { x: size.width - 11, y: Math.round(size.height * 0.72), width: 8, height: 12 } });
  const seen = await page.evaluate(async bytes => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const ink = canvas.getContext('2d')!; ink.drawImage(bitmap, 0, 0);
    const data = ink.getImageData(0, 0, bitmap.width, bitmap.height).data; let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
    const h = document.documentElement; const css = getComputedStyle(h);
    const painted = [...document.querySelectorAll('html, body, body *')].slice(0, 400).some(e => getComputedStyle(e).backgroundImage.includes('url(') && getComputedStyle(e).backgroundBlendMode.includes('overlay'));
    return { style: h.dataset.style, mode: h.dataset.mode, grain: css.getPropertyValue('--pp-grain').trim() !== '', painted, light: Math.round(sum / (data.length / 4)) };
  }, [...png]);
  console.log('PRESS LOOK ' + look + ' ' + size.width + ' ' + JSON.stringify(seen));
  const [style, mode] = look.split('-');
  expect(seen.style).toBe(style === 'paint' ? 'paint' : 'studio'); expect(seen.mode).toBe(mode!);
  expect(seen.painted).toBe(style === 'paint');
  if (mode === 'dark') expect(seen.light).toBeLessThan(70); else expect(seen.light).toBeGreaterThan(190);
};
const shoot = async (name: string, width: number, look: Look) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await sleep(900);
  await prove(look);
  await say(name + ' ' + width);
  await page.screenshot({ path: `${shots}/${name}-${width}-${look}.jpg`, type: 'jpeg', quality: 82 });
};
const visit = async (id: string) => { await page.goto(itemUrl(id)); await page.locator('[data-ask-page] .fy-ask-choice').first().waitFor({ timeout: 90_000 }); await sleep(2_500); };
test('one item, wide and narrow', async () => {
  const topic = (await ok('POST', '/v1/topics', { topic: { title: 'What we do when it rains', premise: 'p', context: '', tabs: [] } })).id;
  const make = async (over: Record<string, unknown>) => (await ok('POST', '/v1/agendas', { agenda: {
    title: 'The rain plan of the street party', topic, premise: PREMISE, context: CONTEXT, whereWeAre: WHERE,
    rounds: [{ after: 'I tell every house where to go.', action: { type: 'choice', recommended: 'hall', why: 'It is free all day.', options: OPTIONS } }],
    links: { tasks: [], artifacts: [{ kind: 'plan', title: 'The list of helpers', ref: 'https://example.com/helpers' }] }, ...over } })).id as string;
  const plan = await make({});
  const twice = await make({ title: 'Which band plays from five to eight?', premise: 'Which band plays from five to eight?', whereWeAre: 'Which band plays from five...', context: '', links: { tasks: [], artifacts: [] },
    rounds: [{ after: 'I write to the band.', action: { type: 'choice', recommended: 'owls', why: 'They know our songs.', options: [{ id: 'owls', label: 'The Owls', detail: 'The Owls' }, { id: 'spoons', label: 'Four Spoons', detail: 'They play louder.' }] } }] });
  const paged = (await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, item: item('Where the long table stands', 'choice', {
    need: 'Where should the long table stand?', after: 'I draw it on the plan.', tabs: [{ id: 'costs', title: 'Costs', body: 'The table is free. Twelve cloths cost 24 in all.' }, { id: 'notes', title: 'Notes', body: 'The north side has shade until four.' }],
    options: [{ label: 'North side', detail: 'Shade until four.' }, { label: 'Middle', detail: 'Everybody passes it.' }, { label: 'South wall', detail: 'It is out of the wind.' }], recommended: 'North side', why: 'Shade until four.' }) }));
  const pagedId = (paged.id ?? paged.agenda?.id) as string;
  await visit(plan);
  const card = page.getByRole('button', { name: 'Not now' }).first(); if (await card.isVisible().catch(() => false)) await card.click().catch(() => undefined);

  const chat = world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId) + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat';
  /** Over a page, as he opens it: the chat first, then the item's address inside the app. */
  const over = async (id: string) => {
    await page.setViewportSize({ width: 1280, height: 900 }); await page.goto(chat); await page.locator('.fy-composer').first().waitFor({ timeout: 60_000 }); await sleep(1_500);
    await page.evaluate(target => { history.pushState({}, '', target); dispatchEvent(new PopStateEvent('popstate')); }, new URL(itemUrl(id)).pathname);
    await page.locator('[data-ask-page] .fy-ask-choice').first().waitFor({ timeout: 60_000 }); await sleep(2_000);
    console.log('PRESS over a page ' + (await page.locator('.fy-overlay').count()));
  };

  await wear('paint-dark'); await over(plan); for (const width of [1280, 1920, 390]) await shoot('plan', width, 'paint-dark');
  await over(twice); for (const width of [1280, 390]) await shoot('twice', width, 'paint-dark');
  await over(pagedId); for (const width of [1280, 1920, 390]) await shoot('tabs', width, 'paint-dark');
  await wear('paint-dark', 'balanced'); await over(pagedId); await shoot('width-1200', 1920, 'paint-dark');
  await wear('paint-dark', 'readable'); await over(pagedId); await shoot('width-compact', 1920, 'paint-dark');
});
