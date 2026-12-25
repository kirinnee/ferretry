/**
 * EVERY PAGE WITH A PART SWITCHED OFF, as a person sees it. A home is filled with everything on (a project, a topic, items, tasks), the
 * parts are switched off as a person does it, the compiled daemon starts again on the same home, and each page is opened, read and every
 * button on it pressed. Made-up words only. OFF = the parts that are off, COMBO = the name of the start, WIDE = 390 or 1280.
 */
import { beforeAll, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(1_550_000);
const combo = process.env.COMBO ?? 'x';
const off = (process.env.OFF ?? '').split(',').filter(id => id !== '');
const wide = Number(process.env.WIDE ?? '390');
const shots = process.env.SHOTS ?? '/tmp/topics-off';
const PRESS_FOR = Number(process.env.PRESS_MINUTES ?? '16') * 60_000;
mkdirSync(shots, { recursive: true });
const say = (kind: string, value: Record<string, unknown>): void => {
  const line = JSON.stringify({ kind, combo, wide, ...value });
  appendFileSync(join(shots, 'facts.jsonl'), `${line}\n`);
  console.log(`OFF ${line.slice(0, 700)}`);
};
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);
const first = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]?.slice(0, 220) ?? '';

let world: World;
let page: Page;
let context: BrowserContext;
const errors: string[] = [];
const ids: Record<string, string> = {};
type Answer = { status: number; text: string };
type Send = (method: string, path: string, body?: unknown, ferret?: string) => Promise<Answer>;

/** An item in the shape a ferret writes one. */
const agenda = (title: string, premise: string, action: Record<string, unknown>, topic?: string, tabs?: unknown): Record<string, unknown> => ({
  item: { title, ...(topic === undefined ? {} : { topic }), about: premise, where: 'not-needed', need: `${title}, please.`, tabs: tabs ?? 'not-needed', ...action, after: premise, urgency: 1 },
});
const MONTH = { type: 'choice', options: [{ label: 'June' }, { label: 'July' }], recommended: 'June', why: 'It is dry.' };
const NAME = { type: 'form', fields: [{ id: 'name', type: 'text', label: 'What is the tent called?' }] };

const make = async (send: Send, key: string, path: string, body: unknown, ferret?: string): Promise<string | undefined> => {
  const made = await send('POST', path, body, ferret);
  const id = made.status < 300 ? (JSON.parse(made.text) as { id?: string; task?: { id?: string } }) : undefined;
  const value = id?.id ?? id?.task?.id;
  if (value !== undefined) ids[key] = value;
  say('made', { key, path, status: made.status, id: value, ...(made.status < 300 && value !== undefined ? {} : { answer: made.text.slice(0, 300) }) });
  return value;
};
const task = (title: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'feature',
  title,
  ask: { text: 'Please get the camping things ready.', source: 'chat' },
  premise: 'Six people need beds.',
  ...more,
});

/** The first start: everything on. What is made here stays in the home when the parts go off. */
(globalThis as { fillHome?: unknown }).fillHome = async (home: string, url: string, admin: string): Promise<void> => {
  const send: Send = async (method, path, body, ferret) => {
    const answer = await fetch(`${url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${admin}`,
        'content-type': 'application/json',
        'x-ferretry-client': 'cli',
        ...(ferret === undefined ? {} : { 'x-ferretry-session-id': ferret }),
        ...(method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: answer.status, text: await answer.text() };
  };
  const record = JSON.parse(await Bun.file(join(home, 'state', 'ferrets', TALK_FERRET, 'ferret.json')).text()) as { folder: string };
  const git = Bun.spawnSync(['git', 'init', '-q', record.folder]);
  say('git', { exit: git.exitCode });
  await make(send, 'project', '/v1/projects', { kind: 'existing-folder', path: record.folder, name: 'Camping' });
  if (ids.project !== undefined) {
    const on = await send('PUT', `/v1/board/projects/${ids.project}/switch`, { on: true });
    say('board of the project', { status: on.status, answer: on.text.slice(0, 200) });
  }
  const topic = await make(send, 'topic', '/v1/topics', { topic: { title: 'The family trip', premise: 'A trip for six people.', context: 'Made-up words.', tabs: [{ id: 'plan', title: 'Plan', type: 'summary', body: 'Six people, one lake, four nights.' }, { id: 'costs', title: 'Costs', type: 'markdown', body: '# Costs\n\n| What | Euros |\n| --- | --- |\n| Place | 240 |\n| Food | 180 |\n\n- The van is free.\n- **Fuel** is shared.\n\n```\nplace + food = 420\n```' }] } }, TALK_FERRET);
  await make(send, 'empty', '/v1/topics', { topic: { title: 'The old tent', premise: 'Mend it one day.', context: '', tabs: [] } }, TALK_FERRET);
  await make(send, 'month', '/v1/agendas', agenda('Pick the month', 'The weather decides when everybody travels.', MONTH, topic), TALK_FERRET);
  await make(send, 'tent', '/v1/agendas', agenda('Name the tent', 'A label gets sewn onto its bag.', NAME, topic), TALK_FERRET);
  await make(send, 'booked', '/v1/agendas', agenda('The place is booked', 'Four nights beside a lake are paid.', { type: 'got-it' }, topic), TALK_FERRET);
  await make(send, 'road', '/v1/agendas', agenda('Coast or hills by car', 'Driving takes three hours either way.', { ...MONTH, options: [{ label: 'Coast' }, { label: 'Hills' }], recommended: 'Coast', why: 'It has more places to stop.' }, topic), TALK_FERRET);
  await make(send, 'jobs', '/v1/agendas', agenda('Three jobs before leaving', 'The van is loaded in the morning.', { type: 'todo', steps: [{ id: 'gas', text: 'Fill the gas bottle' }, { id: 'keys', text: 'Leave the spare keys' }] }, topic, [{ id: 'plan', 'from-topic': 'plan' }]), TALK_FERRET);
  await make(send, 'beds', '/v1/board/tasks', task('Buy six beds', { ...(ids.month === undefined ? {} : { thread: ids.month }) }), TALK_FERRET);
  await make(send, 'lamp', '/v1/board/tasks', task('Mend the lamp'), TALK_FERRET);
  const missing = ['project', 'topic', 'empty', 'month', 'tent', 'booked', 'road', 'jobs', 'beds', 'lamp'].filter(key => ids[key] === undefined);
  if (missing.length > 0) throw new Error(`the home is not full, never made: ${missing.join(', ')}`);
  const file = JSON.parse((await send('GET', '/v1/config/file?path=plugins.yaml')).text) as { text: string; etag: string };
  if (off.length > 0) {
    const text = process.env.BARE === '1' ? file.text.replace(/^work: on\n/mu, '') : `${file.text.trimEnd()}\n${off.map(id => `  ${id}: off\n`).join('')}`;
    const put = await send('PUT', '/v1/config/file', { path: 'plugins.yaml', text, etag: file.etag });
    say('switch', { status: put.status, answer: put.text.slice(0, 200) });
  }
};

beforeAll(async () => {
  world = await startWorld({ seed: 11, talk: true, board: false, daemonBinary: process.env.FYD });
  const list = JSON.parse((await world.adminCall('GET', '/v1/plugins')).text) as { plugins: { id: string; on: boolean }[] };
  const state = Object.fromEntries(['topics', 'agenda', 'board', 'loops'].map(id => [id, list.plugins.find(one => one.id === id)?.on ?? 'not there']));
  say('parts', state);
  for (const id of off) if (state[id] !== false) throw new Error(`${id} is not off: ${JSON.stringify(state)}`);
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  page.on('console', one => void (one.type() === 'error' && errors.push(one.text().slice(0, 200))));
  page.on('pageerror', one => void errors.push(`page error: ${one.message.slice(0, 200)}`));
  page.on('dialog', one => void one.dismiss().catch(() => undefined));
  await page.setViewportSize({ width: wide, height: wide === 390 ? 844 : 900 });
  await page.goto(target.url);
  await page.evaluate(fragment => void (window.location.hash = fragment), target.fragment);
  await pageSettled(page, 60_000);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
});

const base = (): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
const still = async (): Promise<void> => {
  let last = '';
  for (let turn = 0; turn < 16; turn += 1) {
    const now = await page.evaluate(() => `${location.href}|${document.body.innerText.length}|${document.querySelectorAll('*').length}${/^(Loading|Reading|Opening) .*…$/mu.test(document.body.innerText) ? `busy${String(performance.now())}` : ''}`).catch(() => '');
    if (now === last && now !== '') return;
    last = now;
    await sleep(450);
  }
};
const open = async (path: string): Promise<void> => {
  await page.goto(`${base()}${path}`, { timeout: 45_000 });
  await still();
  const later = page.getByRole('button', { name: 'Not now' }).first();
  if (await later.isVisible().catch(() => false)) {
    await later.click({ timeout: 3_000 }).catch(() => undefined);
    await still();
  }
};
const WORDS: Record<string, string> = { topics: '\\btopics?\\b', agenda: '\\bagendas?\\b', board: '\\b(tasks?|board)\\b' };
/** What the page says: the lines that speak of a part that is off, in what is read and in what a reader hears. */
const read = async () =>
  page.evaluate(patterns => {
    const seen = (el: Element): boolean => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    };
    const text = document.body.innerText;
    const lines = text.split('\n').map(line => line.trim()).filter(line => line !== '');
    const heard = Array.from(document.querySelectorAll('[aria-label],[title],[placeholder]'))
      .filter(seen)
      .flatMap(el => ['aria-label', 'title', 'placeholder'].map(name => el.getAttribute(name)).filter((one): one is string => one !== null));
    const speaks: Record<string, string[]> = {};
    for (const [id, source] of Object.entries(patterns)) {
      const word = new RegExp(source, 'iu');
      speaks[id] = [...new Set([...lines.filter(line => word.test(line)), ...heard.filter(line => word.test(line)).map(line => `(label) ${line}`)])].map(line => line.slice(0, 170)).slice(0, 12);
    }
    return {
      url: location.pathname.replace(/fy_daemon_[A-Za-z0-9_-]+/u, '<d>') + location.search,
      chars: text.trim().length,
      head: lines.join(' / ').slice(0, 420),
      sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
      raw: /\bundefined\b|\[object |\bNaN\b|\bnull\b/u.exec(text)?.[0],
      uuid: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u.test(text),
      tabs: Array.from(document.querySelectorAll('[role=tab]')).filter(seen).map(el => (el.textContent ?? '').trim().slice(0, 30)),
      boxes: Array.from(document.querySelectorAll('input,textarea')).filter(seen).map(el => el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? '').filter(one => one !== ''),
      trouble: lines.filter(line => /something went wrong|unexpected|could not|not found|unavailable|failed|try again|is off on|not on this/iu.test(line)).slice(0, 6),
      speaks,
    };
  }, Object.fromEntries(off.map(id => [id, WORDS[id] ?? id])));

let picture = 0;
const shot = async (name: string): Promise<void> => {
  picture += 1;
  await page
    .screenshot({ path: join(shots, `${combo}-${String(wide)}-${String(picture).padStart(3, '0')}-${name.replace(/[^a-z0-9]+/giu, '_').slice(0, 50)}.jpg`), type: 'jpeg', quality: 55, scale: 'css', timeout: 20_000 })
    .catch(() => undefined);
};

/** Marks every thing on the page that can be pressed, and names it. */
const pressable = async (): Promise<{ n: number; name: string; key: string; shell: boolean; href: string | null; chosen: boolean }[]> =>
  page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('button,[role=button],a[href],[role=tab],[role=switch],[role=menuitem],[role=checkbox],[role=radio],summary,input[type=checkbox],input[type=radio],select'));
    const counts = new Map<string, number>();
    const out: { n: number; name: string; key: string; shell: boolean; href: string | null; chosen: boolean }[] = [];
    all.forEach((el, n) => {
      el.setAttribute('data-press', String(n));
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (box.width < 1 || box.height < 1 || style.visibility === 'hidden') return;
      if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return;
      const name = (el.getAttribute('aria-label') ?? (el.textContent ?? '').trim() ?? '').replace(/\s+/gu, ' ').slice(0, 60) || el.getAttribute('title') || el.tagName.toLowerCase();
      const shell = el.closest('nav,aside,header,[data-rail],[data-tab-bar]') !== null;
      const kind = `${shell ? 'shell' : 'page'}:${el.getAttribute('role') ?? el.tagName.toLowerCase()}:${name}`;
      const nth = counts.get(kind) ?? 0;
      counts.set(kind, nth + 1);
      out.push({ n, name, key: `${kind}#${String(nth)}`, shell, href: el.getAttribute('href'), chosen: ['aria-selected', 'aria-current', 'aria-checked', 'aria-pressed'].some(flag => !['false', null].includes(el.getAttribute(flag))) });
    });
    return out;
  });
/** Everything a press can change that a person could notice. */
const look = async (): Promise<string> =>
  page.evaluate(() => {
    const flags = Array.from(document.querySelectorAll('[aria-expanded],[aria-selected],[aria-checked],[aria-pressed],[aria-current],[open],[data-state]'))
      .map(el => ['aria-expanded', 'aria-selected', 'aria-checked', 'aria-pressed', 'aria-current', 'open', 'data-state'].map(name => el.getAttribute(name) ?? '-').join(''))
      .join('|');
    const fields = Array.from(document.querySelectorAll('input,select,textarea')).map(el => `${(el as HTMLInputElement).value}${String((el as HTMLInputElement).checked)}`).join('|');
    const at = document.activeElement;
    const typing = at !== null && /^(INPUT|TEXTAREA|SELECT)$/u.test(at.tagName) ? at.tagName : (at as HTMLElement | null)?.isContentEditable === true ? 'EDIT' : '';
    const places = Array.from(document.querySelectorAll('*')).filter(el => el.scrollTop > 0 || el.scrollLeft > 0).map(el => `${String(Math.round(el.scrollTop))},${String(Math.round(el.scrollLeft))}`).join('|');
    return [location.href, document.body.innerText, document.querySelectorAll('*').length, flags, fields, typing, places, document.documentElement.className, document.fullscreenElement === null].join('§');
  });
const NEVER = /sign out|log out|forget|unpair|revoke|remove this|remove machine|restart|update now|install|shut ?down|erase|reset|delete|disconnect|start fresh|start ferret|copy to|record|microphone|voice|scan|camera/iu;
const pressedShell = new Set<string>();
let until = 0;

const press = async (path: string, name: string): Promise<void> => {
  const list = await pressable();
  const result = { pressed: 0, worked: 0, nothing: [] as string[], chosen: [] as string[], covered: [] as string[], errors: [] as string[], left: [] as string[], opened: [] as string[], gone: [] as string[] };
  let fresh = true;
  for (const one of list) {
    if (one.shell && pressedShell.has(one.key)) continue;
    if (NEVER.test(one.name) || (one.href !== null && /^(https?:|mailto:)/u.test(one.href))) {
      result.left.push(one.name);
      continue;
    }
    if (Date.now() > until) {
      result.left.push(`(no time) ${one.name}`);
      continue;
    }
    if (one.shell) pressedShell.add(one.key);
    try {
      if (!fresh) await open(path);
      const now = (await pressable()).find(other => other.key === one.key);
      if (now === undefined) {
        result.gone.push(one.name);
        continue;
      }
      const before = await look();
      const wrong = errors.length;
      const pages = context.pages().length;
      await page.locator(`[data-press="${String(now.n)}"]`).first().click({ timeout: 4_000 }).catch(async (error: unknown) => {
        const why = (error instanceof Error ? error.message : String(error)).split('\n').find(line => /intercepts|outside of the viewport|not visible|not stable/u.test(line))?.trim().slice(0, 200) ?? first(error);
        result.covered.push(`${one.name}: ${why}`);
        await page.evaluate(n => (document.querySelector(`[data-press="${n}"]`) as HTMLElement | null)?.click(), String(now.n));
      });
      result.pressed += 1;
      let changed = false;
      for (let wait = 0; wait < 6 && !changed; wait += 1) {
        await sleep(350);
        changed = (await look().catch(() => 'moving')) !== before || context.pages().length !== pages;
      }
      await still();
      const after = await read();
      for (const extra of context.pages()) if (extra !== page) await extra.close().catch(() => undefined);
      if (changed) result.worked += 1;
      else (now.chosen ? result.chosen : result.nothing).push(one.name);
      const speaks = Object.entries(after.speaks).filter(([, lines]) => lines.length > 0);
      if (errors.length > wrong) result.errors.push(`${one.name}: ${errors.slice(wrong).join(' / ').slice(0, 200)}`);
      if (after.trouble.length > 0 || after.raw !== undefined || after.sideways || after.chars < 40 || errors.length > wrong || speaks.length > 0) {
        result.opened.push(one.name);
        say('press', { page: name, button: one.name, url: after.url, trouble: after.trouble, raw: after.raw, sideways: after.sideways, chars: after.chars, speaks: Object.fromEntries(speaks), errors: errors.slice(wrong).map(line => line.slice(0, 160)) });
        await shot(`press-${name}-${one.name}`);
      }
      fresh = !changed;
    } catch (error) {
      result.covered.push(`${one.name}: ${first(error)}`);
      fresh = false;
    }
  }
  say('buttons', { page: name, all: list.length, ...result });
};

const visit = async (name: string, path: string, withPress = true): Promise<void> => {
  const wrong = errors.length;
  try {
    await open(path);
    const facts = await read();
    say('page', { page: name, ...facts, errors: errors.slice(wrong) });
    await shot(name);
    if (withPress) await press(path, name);
  } catch (error) {
    say('page', { page: name, failed: first(error) });
    await shot(`failed-${name}`);
  }
};
const settled = async (path: string, id: string): Promise<void> => {
  const now = await world.adminCall('GET', `${path}/${id}`);
  say('state', { id, status: now.status, state: /"state":"([a-z-]+)"/u.exec(now.text)?.[1], answered: /answer/iu.test(now.text), text: now.text.slice(0, 260) });
};

/** Answers one item as a person does: opens it, presses the choice, and sends it when there is a button for it. */
const answer = async (key: string, choice: string, elsewhere = '/asks'): Promise<void> => {
  const id = ids[key];
  if (id === undefined) return say('answer', { key, failed: 'was never made' });
  // Where the Agenda is off the question stands on "Waiting on you" and in the chat: it is answered there.
  if (off.includes('agenda')) {
    try {
      await open(elsewhere);
      const card = page.locator(`[data-question="${id}"]`).first();
      const there = await card.waitFor({ timeout: 8_000 }).then(() => true, () => false);
      const words = there ? (await card.innerText()).replace(/\s+/gu, ' ').slice(0, 420) : (await read()).head;
      await shot(`question-${key}`);
      if (there) await card.getByRole('button', { name: choice, exact: true }).click({ timeout: 5_000 });
      await sleep(1_500);
      const gone = (await page.locator(`[data-question="${id}"]`).count()) === 0;
      say('answer', { key, choice, at: elsewhere.replace(TALK_FERRET, '<ferret>'), there, gone, words, after: (await read()).trouble });
      await shot(`answer-${key}`);
      return await settled('/v1/agendas', id);
    } catch (error) {
      return say('answer', { key, at: elsewhere, failed: first(error) });
    }
  }
  try {
    await open(`/agenda/${TALK_FERRET}/${id}`);
    const here = await read();
    const button = page.getByRole('button', { name: new RegExp(`^${choice}`, 'u') }).or(page.getByRole('radio', { name: new RegExp(`^${choice}`, 'u') })).first();
    const there = await button.isVisible().catch(() => false);
    if (there) await button.click({ timeout: 5_000 });
    await still();
    const send = page.getByRole('button', { name: /^(Send|Submit|Answer|Confirm)/u }).first();
    const sent = await send.isVisible().catch(() => false);
    if (sent) await send.click({ timeout: 5_000 }).catch(() => undefined);
    await sleep(1_500);
    await shot(`answer-${key}`);
    say('answer', { key, choice, there, sent, head: here.head, after: (await read()).head });
    await settled('/v1/agendas', id);
  } catch (error) {
    say('answer', { key, failed: first(error) });
  }
};

/** The way a person goes: menu, list, a topic with each of its tabs, back, an old link. */
const step = async (name: string, work: () => Promise<Record<string, unknown> | undefined>): Promise<boolean> => {
  const wrong = errors.length;
  try {
    const more = await work();
    await still();
    const now = await read();
    say('tour', { step: name, url: now.url, head: now.head, tabs: now.tabs, trouble: now.trouble, raw: now.raw, sideways: now.sideways, chars: now.chars, errors: errors.slice(wrong), ...more });
    await shot(`tour-${name}`);
    return true;
  } catch (error) {
    say('tour', { step: name, url: page.url().replace(/^.*fy_daemon_[A-Za-z0-9_-]+/u, ''), failed: first(error) });
    await shot(`tour-failed-${name}`);
    return false;
  }
};
const seenLink = (name: string) => page.locator('a,button,[role=tab]').filter({ hasText: new RegExp(`^\\s*${name}`, 'u') }).filter({ visible: true }).first();
const tour = async (): Promise<void> => {
  const agendaOn = !off.includes('agenda');
  const topicsOn = !off.includes('topics');
  await step('1 menu', async () => {
    await open('');
    const menu = page.getByRole('button', { name: /^Menu/u }).first();
    if (wide === 390 && (await menu.isVisible().catch(() => false))) await menu.click({ timeout: 5_000 });
    await still();
    const entries = await page.evaluate(() => Array.from(document.querySelectorAll('nav a, aside a, [role=dialog] a, [role=menu] a')).filter(el => el.getBoundingClientRect().height > 0).map(el => (el.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 30)));
    return { entries };
  });
  if (!topicsOn) return;
  if (agendaOn) await open('/agenda');
  const found = await step('2 list', async () => {
    await seenLink('Topics').click({ timeout: 6_000 });
    await still();
    return { trip: await page.getByText('The family trip').filter({ visible: true }).count(), tent: await page.getByText('The old tent').filter({ visible: true }).count() };
  });
  if (!found) await open('/topics');
  await step('3 topic', async () => {
    await page.getByText('The family trip').filter({ visible: true }).first().click({ timeout: 6_000 });
    return undefined;
  });
  const names = await page.evaluate(() => Array.from(document.querySelectorAll('[role=tab]')).filter(el => el.getBoundingClientRect().height > 0).map(el => (el.textContent ?? '').trim()));
  for (const name of names)
    await step(`4 tab ${name}`, async () => {
      await page.getByRole('tab').filter({ hasText: name }).filter({ visible: true }).first().click({ timeout: 6_000 });
      return undefined;
    });
  if (wide === 390) {
    await step('4b page behind Pages', async () => {
      await page.getByRole('tab').filter({ hasText: 'Pages' }).filter({ visible: true }).first().click({ timeout: 6_000 });
      await still();
      await page.getByText('Costs', { exact: true }).filter({ visible: true }).first().click({ timeout: 6_000 });
      await still();
      return { table: await page.getByRole('table').filter({ visible: true }).count(), fuel: await page.getByText('Fuel').filter({ visible: true }).count() };
    });
    await step('4c topic again', async () => { await open(`/topic/${ids.topic ?? 'none'}`); return undefined; });
    await open(agendaOn ? '/agenda' : '/topics');
    if (agendaOn) await seenLink('Topics').click({ timeout: 6_000 }).catch(() => undefined);
    await still();
    await page.getByText('The family trip').filter({ visible: true }).first().click({ timeout: 6_000 }).catch(() => undefined);
    await still();
  }
  await step('5 back', async () => {
    const back = page.getByRole('button', { name: /back|close/iu }).or(page.getByRole('link', { name: /back|← /iu })).filter({ visible: true }).first();
    const name = (await back.getAttribute('aria-label').catch(() => null)) ?? (await back.textContent().catch(() => ''));
    await back.click({ timeout: 6_000 });
    await still();
    return { pressed: name, list: await page.getByText('The old tent').filter({ visible: true }).count() };
  });
  await step('6 old link', async () => { await open(`/topic/${ids.topic ?? 'none'}`); return undefined; });
  await step('7 back from an old link', async () => {
    const back = page.getByRole('button', { name: /back|close/iu }).or(page.getByRole('link', { name: /back|← /iu })).filter({ visible: true }).first();
    await back.click({ timeout: 6_000 });
    await still();
    return { list: await page.getByText('The old tent').filter({ visible: true }).count() };
  });
  await step('8 reload in a tab', async () => {
    await open(`/topic/${ids.topic ?? 'none'}?tab=decisions`);
    await page.reload();
    return undefined;
  });
};

test('every page, and every button on it', async () => {
  const asTalk: Send = (method, path, body) => (world.adminCall as Send)(method, path, body, TALK_FERRET);
  // What is made while the parts are off: an item and a task that name no topic, and one that still names the old one.
  await make(asTalk, 'newItem', '/v1/agendas', agenda('Friday dinner for six', 'Somebody shops for dinner on Friday.', { ...MONTH, options: [{ label: 'Soup' }, { label: 'Rice' }], recommended: 'Soup', why: 'One pot is enough.' }), TALK_FERRET);
  await make(asTalk, 'newOld', '/v1/agendas', agenda('Which boat to borrow', 'The harbour lends one until sunset.', { ...MONTH, options: [{ label: 'Red boat' }, { label: 'Blue boat' }], recommended: 'Red boat', why: 'Its motor starts at once.' }, ids.topic), TALK_FERRET);
  await make(asTalk, 'newTask', '/v1/board/tasks', task('Pack the car'), TALK_FERRET);
  for (const path of ['/v1/topics', `/v1/topics/${ids.topic ?? 'none'}`, `/v1/agendas/${ids.month ?? 'none'}`, '/v1/board/tasks']) {
    const got = await world.adminCall('GET', path);
    say('route', { path, status: got.status, answer: got.text.slice(0, 220) });
  }
  await answer('road', 'Coast');
  await answer('newItem', 'Soup', `/ferrets/${TALK_FERRET}/chat`);
  await answer('newOld', 'Red boat');
  await tour();
  until = Date.now() + PRESS_FOR;
  const list: [string, string][] = [
    ['Home', ''],
    ['Agenda', '/agenda'],
    ['Waiting on you', '/asks'],
    ['Item made before', `/agenda/${TALK_FERRET}/${ids.month ?? 'none'}`],
    ['Item with a form', `/agenda/${TALK_FERRET}/${ids.tent ?? 'none'}`],
    ['Item with a topic page', `/agenda/${TALK_FERRET}/${ids.jobs ?? 'none'}`],
    ['Item answered', `/agenda/${TALK_FERRET}/${ids.road ?? 'none'}`],
    ['Item made while off', `/agenda/${TALK_FERRET}/${ids.newItem ?? ids.newOld ?? 'none'}`],
    ['Topic', `/topic/${ids.topic ?? 'none'}`],
    ['Topic, tasks', `/topic/${ids.topic ?? 'none'}?tab=tasks`],
    ['Topics, the list', '/topics'],
    ['Topic that never was', '/topic/A99'],
    ['Topic, empty', `/topic/${ids.empty ?? 'none'}`],
    ['Board', '/board'],
    ['Board of the project', `/board/${encodeURIComponent(ids.project ?? 'none')}`],
    ['Task on the topic', `/task/${encodeURIComponent(ids.beds ?? 'none')}`],
    ['Task made while off', `/task/${encodeURIComponent(ids.newTask ?? ids.lamp ?? 'none')}`],
    ['Chat', `/ferrets/${TALK_FERRET}/chat`],
    ['Ferrets', '/ferrets'],
    ['Projects', '/projects'],
    ['Project', `/projects/${encodeURIComponent(ids.project ?? 'none')}`],
    ['New ferret', '/new'],
    ['Settings', '/settings'],
    ['Insights', '/insights'],
    ['Warden', '/warden'],
    ['Lessons', '/lessons'],
  ];
  const only = process.env.ONLY === undefined || process.env.ONLY === '' ? undefined : new RegExp(process.env.ONLY, 'u');
  if (only !== undefined) list.splice(0, list.length, ...list.filter(([name]) => only.test(name)));
  for (const [name, path] of list) await visit(name, path, false);
  for (const [name, path] of list) await visit(name, path, true);
  say('end', { pictures: picture, errors: errors.length });
  await context.close().catch(() => undefined);
  await world.stop().catch(() => undefined);
});
