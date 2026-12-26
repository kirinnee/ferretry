/**
 * A DEVICE THAT ONLY READS AND CHATS, as a person sees it at 390: every button that answers, ticks or writes is pressed on a device
 * paired `limited`, then on a full one. After each press: the words on the screen, how often it was sent, and whether anything the
 * home holds has moved. The doors with no button are sent by hand from a limited device's own sealed session. Made-up words only.
 */
import { beforeAll, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { requiredSections, triageDepth } from '../../../plugins/board/contract/index.ts';
import type { DaemonTransport } from '../../src/client/transport.ts';
import { connector, type DirectDial, pairOverDirect } from '../../src/connect/connector.ts';
import { directDial, type SocketLike } from '../../src/session/direct-dial.ts';
import { WebCryptoRelayCrypto } from '../../src/session/webcrypto.ts';
import { toBase64Url } from '../../src/session/wire/index.ts';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(1_400_000);
const shots = process.env.SHOTS ?? '/tmp/rights';
mkdirSync(shots, { recursive: true });
const WORDS = 'This device can read and chat. Answer on another one, or at the computer.';
type Who = 'limited' | 'full';
const say = (kind: string, value: Record<string, unknown>): void => {
  const line = JSON.stringify({ kind, ...value });
  appendFileSync(join(shots, 'facts.jsonl'), `${line}\n`);
  console.log(`RIGHTS ${line.slice(0, 1100)}`);
};
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);
const first = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]?.slice(0, 240) ?? '';

let world: World;
const ids: Record<string, string> = {};
interface Answer { status: number; text: string }
type Admin = (method: string, path: string, body?: unknown, ferret?: string) => Promise<Answer>;
const admin: Admin = (method, path, body, ferret) => (world.adminCall as Admin)(method, path, body, ferret);

const item = (title: string, about: string, action: Record<string, unknown>, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  item: { title, about, where: 'not-needed', need: `${title}, please.`, tabs: 'not-needed', ...action, after: about, urgency: 1, ...more },
});
/** A ferret's own item that carries a Request's fields (the older body: the short one refuses them). */
const cause = (title: string, key: string, topic: string | undefined): Record<string, unknown> => ({
  agenda: { title, ...(topic === undefined ? {} : { topic }), premise: `The ${key} is locked at night.`, whereWeAre: `Standing before the ${key}.`, rounds: [{ action: { type: 'got-it' }, after: `The ${key} is opened.` }] },
  request: { place: 'request', expiresAt: new Date(Date.now() + 7_200_000).toISOString(), default: 'park', problemKey: `made-up-${key}:1` },
  newItem: { reason: 'another door' },
});
const MONTH = { type: 'choice', options: [{ label: 'June' }, { label: 'July' }], recommended: 'June', why: 'It is dry.' };
const JOBS = { type: 'todo', steps: [{ id: 'gas', text: 'Fill the gas bottle' }, { id: 'keys', text: 'Leave the spare keys' }] };
const TRIAGE = {
  kind: 'make', size: 'small',
  clarity: { answers: { doneCheckable: true, placeKnown: true, approachKnown: true, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true }, goalUnclear: false },
  assumptions: [], discovery: null, risk: { level: 'low', tags: [] }, emergency: false,
};
const SPEC = [
  '# Make spec',
  ...[...new Set([...requiredSections('make', triageDepth(TRIAGE as never)), 'Done when', 'Built check'])].flatMap(name => [
    `## ${name}`,
    name === 'Decisions' ? '- wood, not metal [rule]' : name === 'Done when' ? '- G1: six people sleep dry' : name === 'Built check' ? '- run: bun test packages/x (proves G1)' : 'Six beds for the trip.',
    '',
  ]),
  '## Fits with the open work', '- nothing fits: these are made-up beds', '',
].join('\n');

const make = async (key: string, path: string, body: unknown, ferret?: string): Promise<string | undefined> => {
  const made = await admin('POST', path, body, ferret);
  const parsed = made.status < 300 ? (JSON.parse(made.text) as { id?: string; proposalId?: string; task?: { id?: string } }) : undefined;
  const id = parsed?.id ?? parsed?.task?.id ?? parsed?.proposalId;
  if (id !== undefined) ids[key] = id;
  say('made', { key, status: made.status, id, ...(id === undefined ? { answer: made.text.slice(0, 400) } : {}) });
  return id;
};
/** A task the owner asked for, taken to `spec` and given a plan: his yes is then awaited, on an item of its own. */
const plan = async (key: string, title: string): Promise<void> => {
  const id = await make(key, '/v1/board/tasks', { kind: 'feature', title, assignee: TALK_FERRET, ask: { text: 'Please get the camping things ready.', source: 'chat' }, premise: 'Six people need beds.' });
  if (id === undefined) return;
  for (const [method, path, body] of [
    ['POST', 'triage', { triage: TRIAGE, loop: { answer: 'no', why: 'One small thing.' } }],
    ['POST', 'stage', { stage: 'spec' }],
    ['PUT', 'spec', { markdown: SPEC }],
  ] as const) {
    const done = await admin(method, `/v1/board/tasks/${id}/${path}`, body);
    if (done.status >= 300) say('plan', { key, step: path, status: done.status, answer: done.text.slice(0, 500) });
  }
  const state = JSON.parse((await admin('GET', `/v1/board/tasks/${id}/spec`)).text) as { state?: string; agenda?: string };
  if (state.agenda !== undefined) ids[`${key}Item`] = state.agenda;
  say('plan', { key, state: state.state, item: state.agenda });
};

/** Everything a press could move, as the machine tells it to the owner at the computer. */
const READS = (): Record<string, string> => ({
  ...Object.fromEntries(['month', 'booked', 'jobs', 'planItemItem', 'planTaskItem', 'planTabItem', 'tab', 'park', 'face', 'drop', 'open', 'cause', 'request', 'requestAway', 'handRequest', 'handAway'].filter(key => ids[key] !== undefined).map(key => [`item ${key}`, `/v1/agendas/${ids[key] ?? ''}`])),
  ...Object.fromEntries(['planItem', 'planTask', 'planTab', 'planAgain'].filter(key => ids[key] !== undefined).map(key => [`task ${key}`, `/v1/board/tasks/${ids[key] ?? ''}`])),
  topics: '/v1/topics',
  topic: `/v1/topics/${ids.topic ?? 'none'}`,
  agenda: `/v1/ferrets/${TALK_FERRET}/agenda`,
  rules: `/v1/ferrets/${TALK_FERRET}/agenda-rules?all=1`,
  mode: `/v1/ferrets/${TALK_FERRET}/agenda-mode`,
  machine: '/v1/machine/agenda',
  lessons: '/v1/lessons/proposals',
  requests: '/v1/requests',
  requestRows: '/v1/requests/rows',
});
type Held = Record<string, string>;
const held = async (): Promise<Held> => {
  const out: Held = {};
  for (const [name, path] of Object.entries(READS())) {
    const got = await admin('GET', path);
    out[name] = `${got.status} ${got.text}`;
  }
  return out;
};
/** Fields that move by themselves are found first (two reads, nothing pressed) and named in the facts, never silently left out. */
const moved = (before: Held, after: Held): string[] =>
  Object.keys(after).filter(name => before[name] !== after[name]).map(name => {
    const [a, b] = [before[name] ?? '', after[name] ?? ''];
    let at = 0;
    while (at < a.length && a[at] === b[at]) at += 1;
    return `${name}: …${b.slice(Math.max(0, at - 40), at + 90)}`;
  });

const target = async (grants: Who): Promise<{ code: string; fp: string }> => {
  const minted = await admin('POST', '/v1/pair/code', { grants });
  if (minted.status >= 300) throw new Error(`minting a ${grants} code answered ${minted.status}`);
  const body = JSON.parse(minted.text) as { code: string; pairUrl?: string };
  const fp = /(?:^|;)fp=([^;]*)/u.exec(new URL(body.pairUrl ?? 'http://x/#').hash)?.[1] ?? '';
  return { code: body.code, fp };
};
interface Seat { who: Who; page: Page; context: BrowserContext; errors: string[] }
const seat = async (who: Who): Promise<Seat> => {
  const { code, fp } = await target(who);
  const phone = await world.phone();
  const wide = Number(process.env.WIDE ?? 390);
  const context = wide === 390 ? phone.context : await phone.context.browser()!.newContext({ serviceWorkers: 'allow', viewport: { height: 800, width: wide } });
  const page = wide === 390 ? phone.page : await context.newPage();
  const errors: string[] = [];
  page.on('console', one => void (one.type() === 'error' && errors.push(one.text().slice(0, 200))));
  page.on('pageerror', one => void errors.push(`page error: ${one.message.slice(0, 200)}`));
  await page.goto(`${world.siteOrigin}/pair`);
  await page.evaluate(hash => void (window.location.hash = hash), `v1;url=${encodeURIComponent(world.daemonOrigin)};code=${code};fp=${fp}`);
  await pageSettled(page, 60_000);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  say('paired', { who });
  return { who, page, context, errors };
};
const still = async (page: Page): Promise<void> => {
  let last = '';
  for (let turn = 0; turn < 16; turn += 1) {
    const now = await page.evaluate(() => `${location.href}|${document.body.innerText.length}|${document.querySelectorAll('*').length}`).catch(() => '');
    if (now === last && now !== '') return;
    last = now;
    await sleep(450);
  }
};
const open = async ({ page }: Seat, path: string): Promise<void> => {
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`, { timeout: 45_000 });
  await still(page);
  const later = page.getByRole('button', { name: 'Not now' }).first();
  if (!/^\/(agenda|task)\//u.test(path) && (await later.isVisible().catch(() => false))) await later.click({ timeout: 3_000 }).catch(() => undefined);
  await still(page);
};
let picture = 0;
const shot = async ({ page, who }: Seat, name: string): Promise<void> => {
  picture += 1;
  await page.screenshot({ path: join(shots, `${who}-${String(picture).padStart(3, '0')}-${name.replace(/[^a-z0-9]+/giu, '_').slice(0, 40)}.jpg`), type: 'jpeg', quality: 55, scale: 'css', timeout: 20_000 }).catch(() => undefined);
};
const buttons = async (page: Page): Promise<string[]> =>
  page.evaluate(() => Array.from(document.querySelectorAll('button,[role=button],[role=tab],[role=switch],[role=menuitem],[role=radio],input[type=checkbox]')).filter(el => el.getBoundingClientRect().height > 0).map(el => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/gu, ' ').slice(0, 40)).slice(0, 60));

/** How often the daemon was asked to WRITE since the last reset, by door. */
const writes = (): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const { route, status } of world.routeEntries()) {
    if (route.startsWith('GET ')) continue;
    const key = `${route} -> ${String(status)}`;
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
};

interface Press { name: string; path: string; look?: boolean; title?: string; act: (seat: Seat) => Promise<void> }
const named = (page: Page, name: RegExp, role: 'button' | 'tab' | 'radio' | 'checkbox' | 'switch' = 'button'): Locator => page.getByRole(role, { name }).filter({ visible: true }).first();
const click = async (at: Locator): Promise<void> => at.click({ timeout: 8_000 });
const sendIfThere = async (page: Page): Promise<void> => {
  const send = named(page, /^(Send|Submit|Confirm)\b/u);
  if (await send.isVisible().catch(() => false)) await click(send);
};

/** A row of the Inbox by its title, and one act of its "…" menu. */
const row = (page: Page, title: string): Locator => page.locator('li[data-ask]').filter({ hasText: title }).filter({ visible: true }).first();
const fromMenu = async (page: Page, title: string, act: RegExp): Promise<void> => {
  await click(row(page, title).locator('[data-row-more]'));
  await sleep(500);
  await click(page.getByRole('menuitem', { name: act }).filter({ visible: true }).first());
  await sleep(1_200);
};

const presses = (): Press[] => [
  { name: 'Approve a plan, on the agenda', title: 'Mend the lamp', path: `/agenda/${TALK_FERRET}/${ids.planItemItem ?? 'none'}`, act: async ({ page }) => { await click(named(page, /^Approve/u)); await sleep(600); await sendIfThere(page); } },
  { name: 'Approve a plan, on the task page', path: `/task/${ids.planTask ?? 'none'}`, act: async ({ page }) => click(named(page, /^Approve version/u)) },
  { name: 'Approve a plan, in the Spec tab', path: `/agenda/${TALK_FERRET}/${ids.tab ?? 'none'}`, act: async ({ page }) => { await click(page.getByRole('tab').filter({ hasText: /Spec/u }).filter({ visible: true }).first()); await still(page); await click(named(page, /^Approve/u)); } },
  { name: 'Answer a question', title: 'Pick the month', path: `/agenda/${TALK_FERRET}/${ids.month ?? 'none'}`, act: async ({ page }) => { await click(page.getByRole('button', { name: /^June/u }).or(page.getByRole('radio', { name: /^June/u })).filter({ visible: true }).first()); await sleep(600); await sendIfThere(page); } },
  { name: 'Got it, notice of a ferret', title: 'The place is booked', path: `/agenda/${TALK_FERRET}/${ids.booked ?? 'none'}`, act: async ({ page }) => click(named(page, /^Got it/u)) },
  { name: 'Got it, notice of the machine', title: 'The made-up disk is filling', path: `/agenda/machine-agenda/${ids.machine ?? 'none'}`, act: async ({ page }) => click(named(page, /^(Got it|Dismiss|Done)/u)) },
  { name: 'Tick a step', path: `/agenda/${TALK_FERRET}/${ids.jobs ?? 'none'}`, act: async ({ page }) => page.getByRole('checkbox').filter({ visible: true }).first().click({ timeout: 8_000 }) },
  { name: 'Change a rule of a ferret', path: `/ferrets/${TALK_FERRET}/chat`, act: async ({ page }) => { await click(named(page, /^Change$/u)); await page.getByRole('textbox', { name: /^New words for rule/u }).fill('Ask me before you buy a tent or a lamp.'); await click(named(page, /^Save$/u)); } },
  { name: 'Remove a rule of a ferret', path: `/ferrets/${TALK_FERRET}/chat`, act: async ({ page }) => { await click(named(page, /^Remove$/u)); await click(named(page, /^Yes, remove$/u)); } },
  { name: 'Accept a lesson', path: '/lessons', act: async ({ page }) => { if (!(await named(page, /^Accept$/u).isVisible().catch(() => false))) await click(named(page, /^Dry the tent/u)); await sleep(500); await click(named(page, /^Accept$/u)); } },
  { name: 'Clear all from agent ferrets', path: '/agenda', act: async ({ page }) => {
    const all = page.locator('[data-agenda-clear-agents-button]');
    const more = page.locator('[data-agenda-more]').filter({ visible: true }).first();
    if (!(await all.isVisible().catch(() => false)) && (await more.isVisible().catch(() => false))) { await click(more); await sleep(500); }
    if (!(await all.isVisible().catch(() => false))) await click(page.getByRole('button', { name: /^Agents/u }).or(page.getByRole('tab', { name: /^Agents/u })).or(page.getByRole('radio', { name: /^Agents/u })).filter({ visible: true }).first());
    await click(all);
    await sleep(1_500);
    const yes = page.locator('[data-clear-confirm-button]');
    if (await yes.isVisible().catch(() => false)) await click(yes);
  } },
  { name: 'Inbox row: Got it on its face', path: '/agenda', act: async ({ page }) => click(row(page, 'The lake is quiet').locator('[data-row-answer]')) },
  { name: 'Inbox row: Not needed', path: '/agenda', act: async ({ page }) => { await fromMenu(page, 'Which stove to take', /^Not needed/u); await click(page.locator('[data-row-close]').filter({ visible: true }).first()); } },
  { name: 'Inbox row: Later', path: '/agenda', act: async ({ page }) => fromMenu(page, 'Two jobs before leaving', /^Later: /u) },
  { name: 'Request: open it', path: '/agenda', look: true, act: async ({ page }) => click(row(page, 'A made-up command').locator('[data-request-open]')) },
  { name: 'Request: Later', path: '/agenda', act: async ({ page }) => fromMenu(page, 'A made-up command', /^Later: /u) },
  { name: 'Request: Put away', path: '/agenda', act: async ({ page }) => fromMenu(page, 'A made-up login ended', /^Put away/u) },
  { name: 'Agenda mode, in the Modes menu', path: `/ferrets/${TALK_FERRET}/chat`, act: async ({ page }) => {
    const mode = page.getByRole('checkbox', { name: /Agenda mode/u }).or(page.getByRole('switch', { name: /Agenda mode/u })).first();
    for (const name of [/^Options$/u, /^Modes?\b/u]) {
      if (await mode.isVisible().catch(() => false)) break;
      await named(page, name).click({ timeout: 4_000 }).catch(() => undefined);
      await sleep(700);
    }
    await mode.click({ timeout: 6_000, force: true });
  } },
];

const press = async (at: Seat, one: Press): Promise<void> => {
  const { page, who, errors } = at;
  const wrong = errors.length;
  try {
    await open(at, one.path);
    const before = await held();
    const wander = moved(before, await held());
    world.resetCounters();
    let failed: string | undefined;
    await one.act(at).catch((error: unknown) => { failed = first(error); });
    await sleep(2_500);
    const sent = writes();
    const text = await page.evaluate(() => document.body.innerText).catch(() => '');
    const alerts = await page.locator('[role=alert],[role=status]').filter({ visible: true }).allInnerTexts().catch(() => []);
    await shot(at, one.name);
    // Is it sent again and again? The same count after another eight seconds.
    await sleep(8_000);
    const later = writes();
    const after = await held();
    const lateAlerts = await page.locator('[role=alert],[role=status]').filter({ visible: true }).allInnerTexts().catch(() => []);
    const lateSentence = (await page.evaluate(() => document.body.innerText).catch(() => '')).includes(WORDS);
    let inbox: unknown;
    if (one.title !== undefined) {
      await shot(at, `later-${one.name}`);
      await open(at, '/agenda');
      const mine = row(page, one.title);
      inbox = (await mine.isVisible().catch(() => false)) ? (await mine.innerText().catch(() => '')).replace(/\s+/gu, ' ').slice(0, 300) : 'no such row';
      await shot(at, `inbox-after-${one.name}`);
      await open(at, one.path);
      const again = await page.evaluate(() => document.body.innerText).catch(() => '');
      say('again', { who, press: one.name, sentenceOnItem: again.includes(WORDS), item: again.replace(/\s+/gu, ' ').slice(0, 500) });
      await shot(at, `item-after-${one.name}`);
    }
    say('press', {
      who, press: one.name, failed, ...(failed === undefined && one.look !== true ? {} : { url: page.url().replace(/^.*fy_daemon_[A-Za-z0-9_-]+/u, ''), buttons: await buttons(page), head: text.replace(/\s+/gu, ' ').slice(0, 500) }),
      sentence: text.includes(WORDS), lateSentence, lateAnswered: lateAlerts.filter(line => /^Answered/u.test(line)), inbox, sideways: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).catch(() => -1), alerts: alerts.map(line => line.replace(/\s+/gu, ' ').slice(0, 200)).filter(line => line !== ''),
      other: (text.match(/[^\n]*(could not be reached|something went wrong|unlock|Saving…|try again)[^\n]*/giu) ?? []).slice(0, 4),
      sent, later: JSON.stringify(later) === JSON.stringify(sent) ? 'the same' : later, blank: text.trim().length < 40, moved: moved(before, after), wander, errors: errors.slice(wrong),
    });
  } catch (error) {
    say('press', { who, press: one.name, broke: first(error) });
    await shot(at, `broke-${one.name}`);
  }
};

const chat = async (at: Seat, words: string): Promise<void> => {
  try {
    await open(at, `/ferrets/${TALK_FERRET}/chat`);
    const box = at.page.getByRole('textbox', { name: 'Message' }).filter({ visible: true }).first();
    await box.click({ timeout: 10_000 });
    await at.page.keyboard.type(words);
    world.resetCounters();
    await click(named(at.page, /^Send/u));
    await sleep(3_000);
    const text = await at.page.evaluate(() => document.body.innerText);
    say('chat', { who: at.who, words, onScreen: text.includes(words), box: await box.innerText().catch(() => ''), sent: writes(), refused: text.includes(WORDS) });
    await shot(at, 'chat');
  } catch (error) {
    say('chat', { who: at.who, failed: first(error), buttons: await buttons(at.page).catch(() => []) });
    await shot(at, 'chat-failed');
  }
};
const reads = async (at: Seat): Promise<void> => {
  for (const [name, path, needle] of [['agenda', '/agenda', 'Pick the month'], ['item', `/agenda/${TALK_FERRET}/${ids.month ?? 'none'}`, 'weather decides'], ['topic', `/topic/${ids.topic ?? 'none'}`, 'The family trip'], ['task', `/task/${ids.planTask ?? 'none'}`, 'Buy six beds'], ['board', '/board', ''], ['lessons', '/lessons', 'tent']] as const) {
    await open(at, path).catch(() => undefined);
    const text = await at.page.evaluate(() => document.body.innerText).catch(() => '');
    say('read', { who: at.who, page: name, there: needle === '' ? text.trim().length > 80 : text.includes(needle), chars: text.trim().length });
    await shot(at, `read-${name}`);
  }
};

/** A device's own sealed session, with no page: the app's own pairing and transport over the real listener. */
const byHand = async (grants: Who): Promise<DaemonTransport> => {
  const relay = new WebCryptoRelayCrypto(crypto.subtle);
  const direct: DirectDial = to => directDial({ address: to.address, daemonId: to.daemon, openSocket: url => new WebSocket(url) as unknown as SocketLike, after: (ms, run) => void setTimeout(run, ms) });
  const { code } = await target(grants);
  const key = await relay.generateDeviceKey();
  const handle = relay.deviceKeyHandle(key.privateKey);
  const paired = await pairOverDirect(relay, direct)({ address: world.daemon.url, daemonId: world.daemonId, code, key: { deviceName: `by hand ${grants}`, publicKey: toBase64Url(key.publicKeySpki), key: handle, save: async () => {} } } as never);
  const deviceId = String((paired.response as { deviceId?: unknown }).deviceId);
  const claims = { claim: async () => ({ deviceId, key: handle, appSession: toBase64Url(relay.randomBytes(16)) }), pairingKey: async () => { throw new Error('already paired'); }, forget: async () => {} };
  const transport = await connector({ crypto: relay, claims, carriers: [], direct } as never)({ daemon: world.daemonId, machine: 'fixture', deviceId, address: world.daemon.url, pairedOver: 'direct' } as never);
  if (transport === undefined) throw new Error('no session');
  return transport;
};
const etagOf = async (path: string): Promise<string> => /"etag":"([^"]+)"/u.exec((await admin('GET', path)).text)?.[1] ?? 'none';
const doors = async (): Promise<[string, string, unknown][]> => {
  const month = ids.month ?? 'none';
  const task = ids.planTask ?? 'none';
  const on = ids.topic === undefined ? {} : { topic: ids.topic };
  const open = ids.open ?? 'none';
  const read = await admin('GET', `/v1/ferrets/${TALK_FERRET}/agenda/${open}/document`);
  const paper = await Promise.resolve(read.text).then(text => { const parsed = JSON.parse(text) as Record<string, unknown>; return (parsed.document ?? parsed) as Record<string, unknown>; }).catch(() => ({}));
  const topic = { title: 'A second trip', premise: 'Made up.', context: '', tabs: [] };
  return [
    ['POST', `/v1/agendas/${month}/answer`, { etag: await etagOf(`/v1/agendas/${month}`), reply: { type: 'choice', choice: 'june' } }],
    ['POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id: ids.booked }],
    ['POST', '/v1/machine/agenda', { action: 'dismiss', id: ids.machine ?? 'A1' }],
    ['POST', '/v1/topics', { topic }],
    ['PUT', `/v1/topics/${ids.topic ?? 'none'}`, { etag: await etagOf(`/v1/topics/${ids.topic ?? 'none'}`), topic }],
    ['POST', '/v1/agendas', item(`Soup number ${crypto.randomUUID().slice(0, 4)}`, 'The kitchen closes early.', { type: 'got-it' }, on)],
    ['PUT', `/v1/agendas/${open}`, { etag: await etagOf(`/v1/agendas/${open}`), ...item('Colour of the garden fence', 'Both tins are full.', { type: 'choice', options: [{ label: 'Yellow fence' }, { label: 'Brown fence' }], recommended: 'Yellow fence', why: 'It is seen at night.' }, on) }],
    ['PUT', `/v1/agendas/${ids.jobs ?? 'none'}/ticks`, { round: 1, step: 'keys', text: 'Leave the spare keys', done: true }],
    ['PUT', `/v1/ferrets/${TALK_FERRET}/agenda/${open}`, { ...paper, title: 'Pick yet another boat' }],
    ['POST', `/v1/ferrets/${TALK_FERRET}/agenda-rules`, { action: 'add', words: 'Never buy a red tent.' }],
    ['POST', `/v1/ferrets/${TALK_FERRET}/agenda-rules`, { action: 'replace', id: 'R3', words: 'Never sell the green boat.' }],
    ['POST', `/v1/requests/${ids.cause ?? 'A1'}/end`, { reason: 'resolved' }],
    ['POST', `/v1/requests/${ids.handRequest ?? 'none'}/later`, { until: new Date(Date.now() + 3_600_000).toISOString() }],
    ['POST', `/v1/requests/${ids.handAway ?? 'none'}/put-away`, {}],
    ['POST', '/v1/agenda/clear-agents', { dryRun: true }],
    ['POST', '/v1/agenda/clear-agents', {}],
    ['POST', `/v1/lessons/proposals/${ids.lesson ?? 'none'}`, { action: 'accept' }],
    ['PATCH', `/v1/ferrets/${TALK_FERRET}/agenda-mode`, { enabled: false }],
    ['POST', `/v1/board/tasks/${task}/spec/approve`, { version: 1 }],
    ['POST', `/v1/board/tasks/${task}/hold`, { ask: 'made-up', choice: 'more-rounds' }],
  ];
};
const hand = async (who: Who): Promise<void> => {
  const session = await byHand(who);
  for (const [method, path, body] of await doors()) {
    const before = await held();
    const got = await session.request({ method, path, headers: { 'x-fy-request-id': crypto.randomUUID() }, body }).catch((error: unknown) => ({ status: 0, body: first(error) }));
    await sleep(400);
    const text = JSON.stringify(got.body) ?? '';
    say('door', { who, door: `${method} ${path.replace(TALK_FERRET, ':ferret')}`, body: JSON.stringify(body).slice(0, 60), status: got.status, sentence: text.includes(WORDS), answer: text.slice(0, 260), moved: moved(before, await held()) });
  }
  (session as { close?: () => void }).close?.();
};
const ferretOfItsOwn = async (when: string): Promise<void> => {
  const on = ids.topic === undefined ? {} : { topic: ids.topic };
  const early = when.includes('limited');
  const [title, about, one, two] = early ? ['Seat by the window', 'The train has forty rows.', 'Row nine', 'Row ten'] : ['Colour of the kayak', 'The rental closes at dusk.', 'Red kayak', 'Blue kayak'];
  const id = await make(`own ${when}`, '/v1/agendas', item(title, about, { type: 'choice', options: [{ label: one }, { label: two }], recommended: one, why: 'It is nearer.' }, on), TALK_FERRET);
  const path = `/v1/agendas/${id ?? 'none'}`;
  const put = await admin('PUT', path, { etag: await etagOf(path), ...item(`${title}, asked again`, 'Everything changed since noon.', { type: 'choice', options: [{ label: `${two} at last` }, { label: 'Neither of them' }], recommended: `${two} at last`, why: 'It is wider.' }, on) }, TALK_FERRET);
  say('ferret', { when, raised: id !== undefined, rewrite: put.status, answer: put.text.slice(0, 200), stands: (await admin('GET', path)).text.includes('Everything changed since noon') });
};

/** The other side of each door: an ordinary ferret, on fresh items of its own. Its answers are compared with the same run on the base. */
const ferretDoors = async (): Promise<void> => {
  const on = ids.topic === undefined ? {} : { topic: ids.topic };
  await make('open', '/v1/agendas', item('Bread for the breakfast', 'The baker opens at six.', { type: 'choice', options: [{ label: 'Rye bread' }, { label: 'White bread' }], recommended: 'Rye bread', why: 'It keeps longer.' }, on), TALK_FERRET);
  await make('month', '/v1/agendas', item('Music for the evening', 'The neighbours sleep at ten.', { type: 'choice', options: [{ label: 'June' }, { label: 'Guitar' }], recommended: 'June', why: 'A quiet record.' }, on), TALK_FERRET);
  await make('booked', '/v1/agendas', item('The boat is booked', 'Two hours are paid.', { type: 'got-it' }, on), TALK_FERRET);
  await make('jobs', '/v1/agendas', item('Before the guests arrive', 'The oven needs an hour.', { type: 'todo', steps: [{ id: 'keys', text: 'Leave the spare keys' }, { id: 'oven', text: 'Heat the oven' }] }, on), TALK_FERRET);
  await make('cause', '/v1/agendas', cause('Code for the made-up attic', 'attic', ids.topic), TALK_FERRET);
  await plan('planFerret', 'Sweep the hut');
  const waits = `/v1/board/tasks/${ids.planFerret ?? 'none'}`;
  const yes = await admin('POST', `${waits}/spec/approve`, { version: 1 }, TALK_FERRET);
  say('ferret says yes to a waiting plan', { status: yes.status, answer: yes.text.slice(0, 200), state: /"state":"([^"]+)"/u.exec((await admin('GET', `${waits}/spec`)).text)?.[1] });
  for (const [method, path, body] of await doors()) {
    if (path === '/v1/agenda/clear-agents' && JSON.stringify(body) === '{}') continue;
    const before = await held();
    const got = await admin(method, path, body, TALK_FERRET);
    say('door', { who: 'ferret', door: `${method} ${path.replace(TALK_FERRET, ':ferret')}`, body: JSON.stringify(body).slice(0, 60), status: got.status, sentence: got.text.includes(WORDS), answer: got.text.slice(0, 160), moved: moved(before, await held()).length });
  }
};

beforeAll(async () => {
  world = await startWorld({ seed: 11, talk: true, board: false });
  const record = JSON.parse(await Bun.file(join(world.daemon.home, 'state', 'ferrets', TALK_FERRET, 'ferret.json')).text()) as { folder: string };
  Bun.spawnSync(['git', 'init', '-q', record.folder]);
  const project = await make('project', '/v1/projects', { kind: 'existing-folder', path: record.folder, name: 'Camping' });
  if (project !== undefined) await admin('PUT', `/v1/board/projects/${project}/switch`, { on: true });
  const topic = await make('topic', '/v1/topics', { topic: { title: 'The family trip', premise: 'A trip for six people.', context: 'Made-up words.', tabs: [{ id: 'plan', title: 'Plan', type: 'summary', body: 'Six people, one lake, four nights.' }] } }, TALK_FERRET);
  const on = topic === undefined ? {} : { topic };
  await make('month', '/v1/agendas', item('Pick the month', 'The weather decides when everybody travels.', MONTH, on), TALK_FERRET);
  await make('booked', '/v1/agendas', item('The place is booked', 'Four nights beside a lake are paid.', { type: 'got-it' }, on), TALK_FERRET);
  await make('jobs', '/v1/agendas', item('Two jobs before leaving', 'The van is loaded in the morning.', JOBS, on), TALK_FERRET);
  await plan('planItem', 'Mend the lamp');
  await plan('planTask', 'Buy six beds');
  await plan('planTab', 'Wash the tent');
  await plan('planAgain', 'Oil the stove');
  await make('tab', '/v1/agendas', item('Look at the plan for the tent', 'The tent is washed before the trip.', { type: 'got-it' }, { ...on, tabs: [{ id: 'spec', 'from-work': 'spec', task: ids.planTab }] }), TALK_FERRET);
  const rules = `/v1/ferrets/${TALK_FERRET}/agenda-rules`;
  for (const words of ['Ask me before you buy a tent.', 'Never call before nine.', 'Never sell the boat.']) say('rule', { status: (await admin('POST', rules, { action: 'add', words }, TALK_FERRET)).status });
  const lesson = await admin('POST', '/v1/lessons/proposals/from-evidence', { ferretId: TALK_FERRET, rule: 'Dry the tent before you fold it.', scope: 'global', evidence: [] });
  const lessonId = /"(?:proposalId|id)":"([^"]+)"/u.exec(lesson.text)?.[1];
  if (lessonId !== undefined) ids.lesson = lessonId;
  say('lesson', { status: lesson.status, id: lessonId, answer: lesson.text.slice(0, 200) });
  const notice = await world.raiseAs?.('warden', { kind: 'task', title: 'The made-up disk is filling', why: 'A made-up notice of this machine.' }, crypto.randomUUID(), 'warden.made-up:1').catch((error: unknown) => `failed ${first(error)}`);
  const noticeId = /A[1-9][0-9]*/u.exec(notice ?? '')?.[0];
  if (noticeId !== undefined) ids.machine = noticeId;
  say('notice', { raised: notice?.slice(0, 200), id: noticeId, list: (await admin('GET', '/v1/machine/agenda')).text.slice(0, 300) });
  await make('face', '/v1/agendas', item('The lake is quiet', 'Nobody else is there in June.', { type: 'got-it' }, on), TALK_FERRET);
  await make('drop', '/v1/agendas', item('Which stove to take', 'Both stoves are clean.', MONTH, on), TALK_FERRET);
  await make('open', '/v1/agendas', item('Colour of the garden gate', 'The paint dries by noon.', { type: 'choice', options: [{ label: 'Green gate' }, { label: 'Grey gate' }], recommended: 'Green gate', why: 'It hides the dust.' }, on), TALK_FERRET);
  await make('cause', '/v1/agendas', cause('Key for the made-up cellar', 'cellar', ids.topic), TALK_FERRET);
  // Requests: raised by the daemon itself, as the real ones are. One pair for the presses, one pair for the doors by hand.
  for (const [key, plugin, kind, title, raiseKey] of [
    ['request', 'warden', 'permission', 'A made-up command', 'warden.made-up-request:1'],
    ['requestAway', 'logins', 'task', 'A made-up login ended', 'logins.login-ended:made-up-1'],
    ['handRequest', 'warden', 'permission', 'Another made-up command', 'warden.made-up-request:2'],
    ['handAway', 'logins', 'task', 'Another made-up login ended', 'logins.login-ended:made-up-2'],
  ] as const) {
    const raised = await world.raiseAs?.(plugin, { kind, title, why: 'Made up for this walk.' }, crypto.randomUUID(), raiseKey).catch((error: unknown) => `failed ${first(error)}`);
    const id = raised?.startsWith('failed') === true ? undefined : /A[1-9][0-9]*/u.exec(raised ?? '')?.[0];
    if (id !== undefined) ids[key] = id;
    say('request', { key, id, raised: raised?.slice(0, 200) });
  }
  const requests = await admin('GET', '/v1/requests/rows');
  say('home', { ids, requests: requests.text.slice(0, 200) });
});

test('a device that only reads and chats, then a full one', async () => {
  const only = process.env.ONLY === undefined || process.env.ONLY === '' ? undefined : new RegExp(process.env.ONLY, 'u');
  const list = presses().filter(one => only === undefined || only.test(one.name));
  say('probe of the meter', { example: JSON.stringify(world.routeEntries()[0] ?? null).slice(0, 300) });
  const limited = await seat('limited');
  await reads(limited);
  await chat(limited, 'Hello, is the tent dry?');
  for (const one of list) await press(limited, one);
  await chat(limited, 'And is the lamp mended?');
  await ferretOfItsOwn('after the limited device');
  await hand('limited');
  await chat(limited, 'A last word after all of it.');
  await limited.context.close().catch(() => undefined);
  const full = await seat('full');
  for (const one of list) await press(full, one);
  await hand('full');
  // "Ask again for each act" is on: a full device still says yes to a plan with no passkey (allysa's third commit).
  const again = await admin('PATCH', '/v1/security', { stepUpOnActions: true });
  say('ask again for each act', { status: again.status, answer: again.text.slice(0, 200) });
  await press(full, { name: 'Approve a plan while every act asks again', path: `/task/${ids.planAgain ?? 'none'}`, act: async ({ page }) => click(named(page, /^Approve version/u)) });
  await admin('PATCH', '/v1/security', { stepUpOnActions: false });
  await ferretOfItsOwn('after the full device');
  await ferretDoors().catch((error: unknown) => say('door', { who: 'ferret', broke: first(error) }));
  say('end', { pictures: picture, limitedErrors: limited.errors.length, fullErrors: full.errors.length });
  await full.context.close().catch(() => undefined);
  await world.stop().catch(() => undefined);
});
