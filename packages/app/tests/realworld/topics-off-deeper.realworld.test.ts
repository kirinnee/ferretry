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

setDefaultTimeout(1_500_000);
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
const agenda = (title: string, premise: string, action: Record<string, unknown>, topic?: string, tabs?: unknown, urgency = 1): Record<string, unknown> => ({
  item: { title, ...(topic === undefined ? {} : { topic }), about: premise, where: 'not-needed', need: `${title}, please.`, tabs: tabs ?? 'not-needed', ...action, after: premise, urgency },
  newItem: { reason: 'Another matter of the same trip.' },
});
const MONTH = { type: 'choice', options: [{ label: 'June' }, { label: 'July' }], recommended: 'June', why: 'It is dry.' };
const NAME = { type: 'form', fields: [{ id: 'name', type: 'text', label: 'What is the tent called?' }] };

const make = async (send: Send, key: string, path: string, body: unknown, ferret?: string): Promise<string | undefined> => {
  const made = await send('POST', path, body, ferret);
  const id = made.status < 300 ? (JSON.parse(made.text) as { id?: string; task?: { id?: string } }) : undefined;
  const value = id?.id ?? id?.task?.id;
  if (value !== undefined) ids[key] = value;
  say('made', { key, path, status: made.status, id: value, ...(made.status < 300 && value !== undefined ? {} : { answer: made.text.slice(0, 300) }) });
  if (value === undefined) throw new Error(`${key} was not made: ${made.text.slice(0, 300)}`);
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
  const topic = await make(send, 'topic', '/v1/topics', { topic: { title: 'The family trip', premise: 'A trip for six people.', context: 'Made-up words.', tabs: [{ id: 'plan', title: 'Plan', type: 'summary', body: 'Six people, one lake, four nights.' }] } }, TALK_FERRET);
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
  // For the deeper walk: an answered, a dismissed and a snoozed item, and a one-tap item that shows a page of the topic.
  await make(send, 'look', '/v1/agendas', agenda('Look at the trip plan', 'Every bed is counted in it.', { type: 'got-it' }, topic, [{ id: 'plan', 'from-topic': 'plan' }]), TALK_FERRET);
  await make(send, 'done', '/v1/agendas', agenda('The rain coats are packed', 'Seven coats lie in the blue box.', { type: 'got-it' }, topic), TALK_FERRET);
  await make(send, 'gone', '/v1/agendas', agenda('Borrow a second kettle', 'The neighbour owns a spare one.', { type: 'got-it' }, topic), TALK_FERRET);
  await make(send, 'sleep', '/v1/agendas', agenda('Choose the board games', 'Evenings are long in the hut.', { type: 'got-it' }, topic), TALK_FERRET);
  if (ids.done !== undefined) {
    const etag = (JSON.parse((await send('GET', `/v1/agendas/${ids.done}`)).text) as { etag: string }).etag;
    const got = await send('POST', `/v1/agendas/${ids.done}/answer`, { etag, reply: { type: 'got-it' } });
    say('answered before', { status: got.status, answer: got.text.slice(0, 200) });
  }
  const gone = await send('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id: ids.gone });
  say('dismissed before', { status: gone.status, answer: gone.status === 200 ? '' : gone.text.slice(0, 200) });
  const sleepTag = (JSON.parse((await send('GET', `/v1/agendas/${ids.sleep}`)).text) as { etag: string }).etag;
  const sleeping = await send('POST', `/v1/agendas/${ids.sleep}/answer`, { etag: sleepTag, reply: { type: 'later', until: new Date(Date.now() + 86_400_000).toISOString() } });
  say('snoozed before', { status: sleeping.status, answer: sleeping.status === 200 ? '' : sleeping.text.slice(0, 200) });
  (globalThis as { tasksBefore?: string }).tasksBefore = (await send('GET', `/v1/board/topics/${topic ?? 'none'}`)).text;
  (globalThis as { topicBefore?: string }).topicBefore = (await send('GET', `/v1/topics/${topic ?? 'none'}`)).text;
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
  const host = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string };
  const named = await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: host.etag });
  say('named', { status: named.status });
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
    const now = await page.evaluate(() => `${location.href}|${document.body.innerText.length}|${document.querySelectorAll('*').length}`).catch(() => '');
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

const again = (globalThis as { againHome?: () => Promise<void> });
const topicsLine = async (on: boolean): Promise<void> => {
  const file = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=plugins.yaml')).text) as { text: string; etag: string };
  const text = on ? file.text.replace(/^ {2}topics: off\n/mu, '') : `${file.text.trimEnd()}\n  topics: off\n`;
  const put = await world.adminCall('PUT', '/v1/config/file', { path: 'plugins.yaml', text, etag: file.etag });
  await again.againHome?.();
  const list = JSON.parse((await world.adminCall('GET', '/v1/plugins')).text) as { plugins: { id: string; on: boolean }[] };
  say('switched', { on, put: put.status, topics: list.plugins.find(one => one.id === 'topics')?.on ?? 'not there' });
};
const step = async (name: string, work: () => Promise<Record<string, unknown>>): Promise<void> => {
  const wrong = errors.length;
  let facts: Record<string, unknown>;
  try {
    facts = await work();
  } catch (error) {
    facts = { failed: first(error) };
  }
  const here = await read().catch(() => undefined);
  await shot(name);
  say('deep', { step: name, ...facts, url: here?.url, head: here?.head, trouble: here?.trouble, raw: here?.raw, sideways: here?.sideways, speaks: here?.speaks, errors: errors.slice(wrong) });
};
const rowsOf = async (within: string): Promise<string[]> =>
  (await page.locator(`${within} li`).allInnerTexts()).map(text => text.replace(/\s+/gu, ' ').trim().slice(0, 160));
/** Opens each row of a list from a fresh page and says what it leads to. */
const eachRow = async (name: string, path: string, within: string, before?: () => Promise<void>): Promise<void> => {
  let rows: string[] = [];
  await step(name, async () => {
    await open(path);
    await before?.();
    await still();
    rows = await rowsOf(within);
    return { rows };
  });
  for (let nth = 0; nth < Math.min(rows.length, 12); nth += 1)
    await step(`${name}, row ${String(nth + 1)}`, async () => {
      await open(path);
      await before?.();
      await still();
      await page.locator(`${within} li`).nth(nth).locator('.fy-ask-row__open').first().click({ timeout: 6_000 });
      await still();
      return { row: rows[nth] };
    });
};
const search = async (word: string): Promise<void> => {
  const type = async (): Promise<void> => {
    await page.locator('[data-place-search] input').first().fill(word);
    await page.locator('[data-search-reading]').waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
    await sleep(900);
  };
  await eachRow(`search ${word}`, '/agenda', '[data-search-results]', type);
};
const press1 = async (selector: string): Promise<boolean> => {
  const one = page.locator(selector).first();
  if (!(await one.isVisible().catch(() => false)) || !(await one.isEnabled().catch(() => false))) return false;
  await one.click({ timeout: 5_000 });
  await sleep(1_100);
  await still();
  return true;
};
/** Skip as a person does it: the button where there is one, else a finger to the left on the card's own words. */
const skip = async (): Promise<string | undefined> => {
  if (await press1('[data-deck-skip-button]')) return 'button';
  const before = await page.locator('[data-deck-count]').innerText().catch(() => '');
  const cdp = await context.newCDPSession(page);
  const words = page.locator('[data-deck] .fy-ask-head').first();
  await words.scrollIntoViewIfNeeded({ timeout: 4_000 }).catch(() => undefined);
  const box = await words.boundingBox();
  if (box === null) return undefined;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let part = 1; part <= 10; part += 1) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - (part * 210) / 10, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach().catch(() => undefined);
  await sleep(1_400);
  await still();
  const after = await page.locator('[data-deck-count]').innerText().catch(() => 'end');
  return after === before ? undefined : 'finger';
};
const deck = async (): Promise<void> => {
  await step('deck opens', async () => {
    await open('/agenda');
    await page.getByRole('button', { name: 'Sort quickly' }).click({ timeout: 8_000 });
    await page.locator('[data-deck]').waitFor({ timeout: 15_000 });
    await still();
    return { count: await page.locator('[data-deck-count]').innerText().catch(() => '') };
  });
  let last = '';
  for (let turn = 0; turn < 20; turn += 1) {
    if (await page.locator('[data-deck-done]').isVisible().catch(() => false)) break;
    let title = '';
    await step(`deck card ${String(turn + 1)}`, async () => {
      title = (await page.locator('[data-deck] h1').first().innerText({ timeout: 8_000 })).trim();
      const buttons = (await page.locator('[data-deck] button:visible').allInnerTexts()).map(one => one.replace(/\s+/gu, ' ').trim()).filter(one => one !== '');
      const saysBefore = /Topics are off/u.test(await page.locator('[data-deck]').innerText());
      const tabs = await page.locator('[data-deck] [data-item-tab]').evaluateAll(all => all.map(el => el.getAttribute('data-item-tab')));
      const hidden = await press1('[data-deck] [data-item-tab="plan"]');
      const line = hidden ? await page.locator('[data-item-topics-off]').first().innerText({ timeout: 5_000 }).catch(() => 'NO LINE') : undefined;
      return { title, buttons, tabs, saysBeforeTheTab: saysBefore, line };
    });
    if (turn === 0) {
      await step('deck Later', async () => ({ pressed: await press1('[data-deck-later-button]'), bar: await page.locator('[data-deck-later]').innerText().catch(() => '') }));
      await step('deck Change', async () => ({ pressed: await press1('[data-deck-change]'), row: await page.locator('[data-deck-change-row]').innerText().catch(() => '') }));
      await step('deck Undo', async () => ({ pressed: await press1('[data-deck-undo-button]'), title: await page.locator('[data-deck] h1').first().innerText().catch(() => '') }));
    }
    const answer = page.locator('[data-deck]').getByRole('button', { name: 'Got it', exact: true }).first();
    if (title === 'The boat is paid' && (await answer.isVisible().catch(() => false))) {
      await step('deck Got it', async () => {
        await answer.click({ timeout: 5_000 });
        await sleep(2_500);
        return { answered: title };
      });
    } else if ((await skip()) === undefined) {
      say('deep', { step: 'deck', stuck: title });
      break;
    }
    if (title === last) say('deep', { step: 'deck', same: title });
    last = title;
  }
  await step('deck end', async () => ({ done: await page.locator('[data-deck-done]').innerText().catch(() => 'not reached') }));
};
const later = async (): Promise<void> => {
  const path = `/agenda/${TALK_FERRET}/${ids.food ?? 'none'}`;
  await step('Later on the page', async () => {
    await open(path);
    const buttons = await page.locator('button:visible').evaluateAll(all => all.map(el => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim()));
    const pressed = await press1('[data-ask-later]');
    const choices = (await page.locator('button:visible,[role=menuitem]:visible').allInnerTexts()).map(one => one.replace(/\s+/gu, ' ').trim()).filter(one => one !== '');
    const pick = page.getByRole('menuitem').or(page.getByRole('button', { name: /hour|tomorrow|tonight|week/iu })).first();
    if (!(await page.locator('[data-ask-later-bar]').first().isVisible().catch(() => false)) && (await pick.isVisible().catch(() => false))) await pick.click({ timeout: 4_000 });
    await sleep(1_500);
    return { buttons, pressed, choices: choices.slice(0, 20), bar: await page.locator('[data-ask-later-bar]').first().innerText().catch(() => 'no bar') };
  });
  await step('Change on the page', async () => {
    await page.getByRole('button', { name: /^Change/u }).first().click({ timeout: 5_000 });
    await still();
    return {};
  });
  await step('Undo on the page', async () => {
    if (!(await page.getByRole('button', { name: /^Undo/u }).first().isVisible().catch(() => false))) await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Undo/u }).first().click({ timeout: 5_000 });
    await sleep(1_500);
    return { state: (await world.adminCall('GET', `/v1/agendas/${ids.food ?? 'none'}`)).text.slice(0, 160) };
  });
};
const chat = async (): Promise<void> => {
  const named: [string, string][] = [['topic', ids.topic ?? ''], ['item with a topic page', ids.look ?? ''], ['item', ids.month ?? ''], ['answered item', ids.done ?? ''], ['task', ids.beds ?? '']];
  world.talk?.transcript.append([`Walk words: the trip ^${ids.topic ?? ''} , the plan ^${ids.look ?? ''} , the month ^${ids.month ?? ''} , the boat ^${ids.done ?? ''} , the beds &${ids.beds ?? ''} .`]);
  const line = page.locator('p', { hasText: 'Walk words' }).last();
  await step('chat', async () => {
    await open(`/ferrets/${TALK_FERRET}/chat`);
    await line.waitFor({ timeout: 45_000 });
    await sleep(2_500);
    return { html: (await line.innerHTML()).slice(0, 1_500), text: await line.innerText() };
  });
  for (const [what, id] of named)
    await step(`chat link ${what}`, async () => {
      await open(`/ferrets/${TALK_FERRET}/chat`);
      await line.waitFor({ timeout: 45_000 });
      await sleep(2_000);
      const link = line.locator('a,button', { hasText: id }).first();
      const there = await link.isVisible().catch(() => false);
      if (there) await link.click({ timeout: 6_000 });
      await sleep(1_200);
      await still();
      return { id, there, href: there ? await link.getAttribute('href').catch(() => null) : null };
    });
};
const same = (a: string, b: string): unknown => {
  if (a === b) return 'the same, letter for letter';
  const [x, y] = [a, b].map(text => JSON.parse(text) as Record<string, unknown>) as [Record<string, unknown>, Record<string, unknown>];
  return Object.fromEntries([...new Set([...Object.keys(x), ...Object.keys(y)])].filter(key => JSON.stringify(x[key]) !== JSON.stringify(y[key])).map(key => [key, [JSON.stringify(x[key])?.slice(0, 500), JSON.stringify(y[key])?.slice(0, 500)]]));
};
const list = async (name: string, place: string): Promise<void> => {
  await step(`${name}: ${place}`, async () => {
    await open(`/agenda?place=${place}`);
    const tabs = await page.locator('[data-places-nav] [data-place]').evaluateAll(all => all.map(el => el.getAttribute('data-place')));
    return { tabs, rows: await rowsOf('[data-place-body]') };
  });
};

test('what one press does not reach', async () => {
  const asTalk: Send = (method, path, body) => (world.adminCall as Send)(method, path, body, TALK_FERRET);
  await make(asTalk, 'food', '/v1/agendas', agenda('Pick the food', 'Somebody shops for dinner on Friday.', { ...MONTH, options: [{ label: 'Soup' }, { label: 'Rice' }], recommended: 'Soup', why: 'One pot is enough.' }), TALK_FERRET);
  await make(asTalk, 'boat', '/v1/agendas', agenda('The boat is paid', 'The harbour lends one until sunset.', { type: 'got-it' }), TALK_FERRET);
  await make(asTalk, 'signin', '/v1/agendas', agenda('Sign in to the map shop', 'The map cannot be fetched before that.', { type: 'got-it' }, undefined, undefined, 3), TALK_FERRET);
  await make(asTalk, 'car', '/v1/board/tasks', task('Pack the car'), TALK_FERRET);
  if (process.env.ONLY === 'deck') {
    await deck();
    await topicsLine(true);
    const tasks = await world.adminCall('GET', `/v1/board/topics/${ids.topic ?? 'none'}`);
    const was = (globalThis as { tasksBefore?: string }).tasksBefore ?? '';
    say('tasks of the topic', { status: tasks.status, before: was.slice(0, 600), now: tasks.text.slice(0, 600), beds: (await world.adminCall('GET', `/v1/board/tasks/${ids.beds ?? 'none'}`)).text.slice(0, 600) });
    say('errors', { errors });
    await context.close().catch(() => undefined);
    await world.stop().catch(() => undefined);
    return;
  }
  for (const word of ['trip', 'month', 'plan', 'beds', 'food', 'car']) await search(word);
  await eachRow('Requests', '/agenda?place=requests', '[data-place-body="requests"]');
  await eachRow('Log', '/agenda?place=log', '[data-place-body="log"]');
  for (const filter of ['Needs an answer', 'Updates', 'Later', 'Done'])
    await eachRow(`Inbox ${filter}`, '/agenda', '[data-place-body="inbox"]', async () => {
      await page.locator('[data-place-body="inbox"] button', { hasText: filter }).first().click({ timeout: 6_000 });
    });
  await later();
  await deck();
  await chat();
  // On again: the same home, nothing else touched.
  await topicsLine(true);
  const kept = globalThis as { topicBefore?: string };
  const now = await world.adminCall('GET', `/v1/topics/${ids.topic ?? 'none'}`);
  say('on again', { status: now.status, difference: now.status === 200 && kept.topicBefore !== undefined ? same(kept.topicBefore, now.text) : now.text.slice(0, 300) });
  for (const key of ['month', 'look', 'done', 'gone', 'food', 'boat', 'signin']) {
    const got = await world.adminCall('GET', `/v1/agendas/${ids[key] ?? 'none'}`);
    const body = got.status === 200 ? (JSON.parse(got.text) as { state?: string; topic?: string; agenda?: { title?: string } }) : {};
    say('item on again', { key, id: ids[key], status: got.status, state: body.state, topic: body.topic, title: body.agenda?.title });
  }
  for (const place of ['inbox', 'topics', 'requests', 'log']) await list('on again', place);
  for (const tab of ['', '?tab=decisions', '?tab=tasks', '?tab=log', '?tab=plan'])
    await step(`on again: the old topic ${tab}`, async () => {
      await open(`/topic/${ids.topic ?? 'none'}${tab}`);
      return { tabs: await page.locator('[role=tab]').allInnerTexts() };
    });
  await step('on again: item with the topic page', async () => {
    await open(`/agenda/${TALK_FERRET}/${ids.look ?? 'none'}`);
    return { pressed: await press1('[data-item-tab="plan"]'), text: await page.locator('[role=tabpanel],[data-item-panel]').first().innerText({ timeout: 4_000 }).catch(() => '') };
  });
  await answer('food', 'Soup');
  await list('on again, answered', 'log');
  // Off once more.
  await topicsLine(false);
  for (const place of ['inbox', 'log']) await list('off again', place);
  await step('off again: the old topic link', async () => {
    await open(`/topic/${ids.topic ?? 'none'}`);
    return {};
  });
  say('end', { pictures: picture, errors: errors.length, texts: errors.slice(0, 12) });
  await context.close().catch(() => undefined);
  await world.stop().catch(() => undefined);
});
