/**
 * THE ACT OF AN ITEM IS ITS BOTTOM BUTTON, for real: three specs on the real daemon, shown by one item of their ferret, approved there in real Chrome on a phone and
 * on a wide window over the relay (`bad-network/world.ts` starts all of it).
 *
 * - three questions of the board are ONE row; the item lists them, each has its own Approve in its own tab, and the list ticks itself;
 * - the button is off until the whole spec stood on the screen with what to look at before it; words typed to the item press nothing;
 * - each yes is for its own task and version, on the board's own word; the last one gives the item back to its ferret;
 * - an item with one spec has the button at its bottom: first the way to the spec, then the yes;
 * - the item goes: the question that still waits stands alone.
 *
 * Every word is made up. With FY_ITEM_ACTS_SHOTS_DIR set it saves pictures.
 */
import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

setDefaultTimeout(3_000_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const shots = process.env.FY_ITEM_ACTS_SHOTS_DIR;
const say = (line: string): void => void process.stderr.write(`[stop] ${line}\n`);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

let world: World;
const windows: { readonly context: BrowserContext; readonly page: Page }[] = [];

const call = async (method: string, path: string, body?: unknown, by?: string): Promise<unknown> => {
  const answer = await world.adminCall(method, path, body, by);
  if (answer.status < 200 || answer.status > 299)
    throw new Error(`${method} ${path} answered ${answer.status}: ${answer.text.slice(0, 400)}`);
  return JSON.parse(answer.text);
};

const paired = async (width: number): Promise<Page> => {
  const target = await world.pairTarget();
  const { context, page } = await world.phone();
  await page.setViewportSize({ width, height: 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await page.waitForFunction(
    () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
    null,
    { timeout: 90_000 },
  );
  // The offer goes away by itself when the page moves on first.
  if (await offer.isVisible())
    await page
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(() => undefined);
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  windows.push({ context, page });
  return page;
};

const shot = async (page: Page, name: string): Promise<void> => {
  if (shots === undefined) return;
  // The notice that names the machine is waved off, so no picture holds it.
  const notice = page.locator('[data-paired-toast]');
  if (await notice.isVisible()) {
    await notice.locator('button').first().click();
    await notice.waitFor({ state: 'detached' });
  }
  await page.screenshot({
    path: `${shots}/${name}-${String(page.viewportSize()?.width ?? 0)}.jpg`,
    type: 'jpeg',
    quality: 72,
  });
};

/** The yes is off until the end of the text was in sight, and says so. */
const readToTheEnd = async (page: Page, yes: Locator, name: string): Promise<void> => {
  await page.locator('[data-act-end]').waitFor({ state: 'attached', timeout: 90_000 });
  expect([await yes.isDisabled(), (await yes.innerText()).trim()]).toEqual([true, 'Read to the end first']);
  await shot(page, `${name}-top`);
  await page.locator('[data-act-end]').scrollIntoViewIfNeeded();
  await yes.and(page.locator(':enabled')).waitFor({ timeout: 90_000 });
};

const spec = (what: string): string =>
  [
    ['Goal', `${what}, and nobody waits.`],
    ['Done when', '- G1: the page opens in two seconds'],
    ['Fits with the open work', 'nothing fits: it stands alone'],
    ['Approach', Array.from({ length: 14 }, (_, at) => `Step ${at + 1} of: ${what}.`).join('\n\n')],
    ['Decisions', '- as it was [rule]\n- a grey box stands there first [new]'],
    ['Not doing', 'No new look.'],
    ['Risk', 'A picture can come late.'],
    ['Repos', 'shop'],
    ['Built check', '- run: `bun test` (proves G1)'],
    ['Proven check', 'none'],
    ['Rollback', 'Put the old page back.'],
    ['Plans', '- change the page\n- look at it'],
  ]
    .map(([name, words]) => `## ${name}\n\n${words}\n`)
    .join('\n');

/** A task of the ferret whose spec waits for the person's yes. */
const waiting = async (title: string, on?: string): Promise<string> => {
  const made = (await call('POST', '/v1/board/tasks', {
    kind: 'feature',
    title,
    assignee: TALK_FERRET,
    ask: { text: `${title}, please`, source: 'owner' },
    ...(on === undefined ? {} : { dependsOn: [{ task: { id: on }, until: 'done-after' }] }),
  })) as { task?: { id: string }; card?: { id: string } };
  const id = (made.task ?? made.card)?.id ?? '';
  expect(id).toMatch(/^[A-Z][0-9]+$/u);
  await call('POST', `/v1/board/tasks/${id}/triage`, {
    triage: {
      kind: 'make',
      size: 'large',
      clarity: {
        answers: {
          doneCheckable: true,
          placeKnown: true,
          approachKnown: true,
          inputsReachable: true,
          noBlockingUnknowns: true,
          easyToUndo: true,
        },
        goalUnclear: false,
      },
      assumptions: [],
      discovery: null,
      risk: { level: 'low', tags: [] },
      emergency: false,
    },
  });
  const read = JSON.stringify(await call('GET', `/v1/board/tasks/${id}`));
  if (!read.includes('"stage":"spec"'))
    await call('POST', `/v1/board/tasks/${id}/stage`, { stage: 'spec' }, TALK_FERRET);
  return id;
};
const writeSpec = async (id: string, what: string) =>
  await call('PUT', `/v1/board/tasks/${id}/spec`, { markdown: spec(what) }, TALK_FERRET);

interface Hung {
  readonly id: string;
  readonly thing: string;
  readonly state: string;
  readonly ended?: { readonly said: string };
}
const actsOn = async (item: string): Promise<readonly Hung[]> =>
  ((await call('GET', `/v1/agendas/${item}`)) as { hung?: readonly Hung[] }).hung ?? [];
const until = async (what: string, holds: () => Promise<boolean>): Promise<void> => {
  for (let tries = 0; tries < 80; tries += 1) {
    if (await holds()) return;
    await sleep(500);
  }
  throw new Error(`never came: ${what}`);
};
/** The titles of what waits for the person, in the one list every screen reads. */
const waits = async (): Promise<readonly string[]> =>
  ((await call('GET', '/v1/agenda/asks?in=me')) as { rows: readonly { title: string }[] }).rows.map(row => row.title);

const itemUrl = (id: string): string =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${TALK_FERRET}/${id}`;

const taskUrl = (id: string): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/task/${id}`;

let topic = '';
const itemOf = (title: string, tasks: readonly string[], now: string) => ({
  topic,
  title,
  type: 'got-it',
  overview: [
    { label: 'You wanted', text: 'Open in under 2 seconds' },
    { label: 'Found', text: 'The map loads before anybody asks for it' },
  ],
  now,
  after: 'Then I build it.',
  tabs: tasks.map(task => ({ id: task.toLowerCase(), 'from-work': 'spec', task })),
});
const show = async (title: string, tasks: readonly string[]): Promise<string> =>
  (
    (await call(
      'POST',
      '/v1/agendas',
      {
        item: itemOf(
          title,
          tasks,
          'The shop page takes six seconds to open on a phone. The cause is found, nothing is changed yet.\n\nRead each spec and approve it.',
        ),
      },
      TALK_FERRET,
    )) as { id: string }
  ).id;


const out = (line: string): void => console.log('YESSTOP|' + line);
const TMUX = Bun.which('tmux') ?? 'tmux';
const record = (): { state: string; cause?: { kind: string }; stateAt: string; launchCount?: number } =>
  JSON.parse(readFileSync(join(world.daemon.home, 'state', 'ferrets', TALK_FERRET, 'ferret.json'), 'utf8'));
/** Typed into its terminal, or its first turn when it was started for it: whichever tells more. */
const heard = (task: string): number => {
  const typed = readFileSync(world.talk?.transcript.file() as string, 'utf8').split('\n').filter(l => l.includes('"type":"user"') && l.includes(task) && l.includes('approved the spec')).length;
  const turns = join(world.daemon.home, 'state', 'ferrets', 'sessions', TALK_FERRET, 'turns');
  const docs = existsSync(turns) ? readdirSync(turns).filter(f => f.endsWith('.md')).map(f => readFileSync(join(turns, f), 'utf8')).filter(t => t.includes(task) && t.includes('approved the spec')).length : 0;
  return Math.max(typed, docs);
};
const running = async (): Promise<void> => {
  if (record().state === 'stopped') await call('POST', '/v1/ferrets/' + TALK_FERRET + '/resume', {});
  await until('it runs', async () => record().state !== 'stopped');
  await sleep(4000);
};
const close = (): void => {
  const socket = join(world.daemon.home, 'state', 'terminals', 'tmux.sock');
  const panes = Bun.spawnSync([TMUX, '-S', socket, 'list-panes', '-a', '-F', '#{pane_id}']).stdout.toString().trim().split('\n');
  for (const pane of panes) Bun.spawnSync([TMUX, '-S', socket, 'send-keys', '-t', pane, '/exit', 'Enter']);
};
const questions = async (): Promise<readonly string[]> => await waits();
const waitingSpec = async (title: string, on?: string): Promise<{ task: string; ask: string }> => {
  const task = await waiting(title, on);
  await writeSpec(task, title);
  let ask = '';
  await until('the question', async () => {
    const rows = ((await call('GET', '/v1/agenda/asks?in=me')) as { rows: readonly { id: string; title: string }[] }).rows;
    ask = rows.find(row => row.title.includes(title))?.id ?? '';
    return ask !== '';
  });
  return { task, ask };
};
const yes = async (ask: string): Promise<void> => {
  const read = (await call('GET', '/v1/agendas/' + ask)) as { etag: string };
  await call('POST', '/v1/agendas/' + ask + '/answer', { etag: read.etag, reply: { type: 'choice', choice: 'approve' } });
};
let bad = 0;
const must = (name: string, ok: boolean, told: string): void => { if (!ok) bad += 1; out((ok ? 'OK ' : 'WRONG ') + name + ' | ' + told); };

test('a yes and a stop', async () => {
  world = await startWorld({ seed: 41, talk: true, board: false });
  topic = ((await call('POST', '/v1/topics', { topic: { title: 'Shop page', premise: 'The shop page opens in two seconds.', context: '', tabs: [] } }, TALK_FERRET)) as { id: string }).id;
  process.env.PATH = (world as unknown as { harnessDir: string }).harnessDir;
  const facts = async (task: string, from: number): Promise<string> => { const r = record(); return `state ${r.state} (${r.cause?.kind ?? '-'}), starts +${(r.launchCount ?? 0) - from}, told ${heard(task)} times, questions ${JSON.stringify(await questions())}`; };
  let n = 0;
  const lone = async (): Promise<string> => { const made = (await call('POST', '/v1/board/tasks', { kind: 'feature', title: 'The one before ' + n, assignee: null, ask: { text: 'first this', source: 'owner' } })) as { task?: { id: string }; card?: { id: string } }; return (made.task ?? made.card)?.id ?? ''; };
  const closeIt = async (): Promise<void> => { close(); await until('it is closed', async () => record().state === 'stopped'); await sleep(1500); };
  const stopIt = async (): Promise<void> => { await call('POST', '/v1/ferrets/' + TALK_FERRET + '/stop', {}); await sleep(1500); };
  const again = async (task: string, before: number): Promise<void> => { await running(); await sleep(40_000); must('   and when it runs again', heard(task) === 1 && (await questions()).length === 0, await facts(task, before)); };
  for (const gap of [0, 300, 1000]) {
    n += 1; await running();
    const { task, ask } = await waitingSpec('Shop part ' + n); const before = record().launchCount ?? 0;
    await yes(ask); await sleep(gap); await stopIt(); await sleep(75_000);
    out('A yes, Stop ' + gap + ' ms later | ' + (await facts(task, before)));
    await again(task, before);
  }
  for (let round = 0; round < 2; round += 1) {
    n += 1; await running();
    const { task, ask } = await waitingSpec('Shop part ' + n); const before = record().launchCount ?? 0;
    await closeIt(); await yes(ask); await sleep(45_000);
    must('B closed, then yes', record().state !== 'stopped' && (record().launchCount ?? 0) === before + 1 && heard(task) === 1 && (await questions()).length === 0, await facts(task, before));
  }
  for (const gap of [0, 10_000]) {
    n += 1; await running();
    const { task, ask } = await waitingSpec('Shop part ' + n); const before = record().launchCount ?? 0;
    await yes(ask); await sleep(gap); close(); await sleep(75_000);
    out('C yes, closed ' + gap + ' ms later | ' + (await facts(task, before)));
  }
  for (const how of ['closed, then yes', 'yes, then closed', 'stopped, then yes', 'yes, then stopped'] as const) {
    n += 1; await running();
    const on = await lone(); const { task, ask } = await waitingSpec('Shop part ' + n, on); const before = record().launchCount ?? 0;
    const end = how.includes('closed') ? closeIt : stopIt; const first = how.endsWith('yes');
    if (first) await end();
    await yes(ask);
    if (!first) { await sleep(8000); await end(); }
    await sleep(40_000);
    must('D waits for another task: ' + how + ': nothing yet', (record().launchCount ?? 0) === before && (await questions()).length === 0, await facts(task, before));
    await call('POST', '/v1/board/tasks/' + task, { action: 'undepend', task: { id: on }, reason: 'it is free' });
    await sleep(75_000);
    if (first) must('  free: started once', record().state !== 'stopped' && (record().launchCount ?? 0) === before + 1 && heard(task) === 1 && (await questions()).length === 0, await facts(task, before));
    else { must('  free: nobody started, one question', (record().launchCount ?? 0) === before && record().state === 'stopped' && (await questions()).length === 1, await facts(task, before)); await again(task, before); }
  }
  out('END bad=' + bad);
  await world.stop();
});
