import { afterAll, beforeAll, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
let world: World;
let page: Page;
let context: BrowserContext;
let token = '';
const say = (what: string, value: unknown = ''): void =>
  console.log(`SAW ${what}: ${(typeof value === 'string' ? value : JSON.stringify(value)).replace(/\s+/gu, ' ').slice(0, 1500)}`);
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
const FY = join(import.meta.dir, '../../../cli/bin/fy.ts');
const REAL_PATH = process.env.PATH ?? '';

const fy = async (who: 'owner' | 'ferret', ...args: string[]) => {
  const proc = Bun.spawn({
    cmd: [process.execPath, FY, ...args],
    cwd: join(import.meta.dir, '../../../..'),
    env: {
      PATH: REAL_PATH,
      HOME: join(world.daemon.home, '..'),
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      LANG: 'C.UTF-8',
      FY_HOME: world.daemon.home,
      FY_URL: world.daemon.url,
      FY_MODEL_CATALOG: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
      ...(who === 'owner' ? {} : { FY_SESSION_ID: TALK_FERRET, FY_SESSION_TOKEN: token }),
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { out, err, code };
};
const filesUnder = async (folder: string): Promise<string[]> =>
  (await readdir(folder, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).map(e => join(e.parentPath, e.name));

/** Every line the stand-in claude was really handed in its pane. */
const handed = async (): Promise<string[]> => {
  const text = await readFile(world.talk?.transcript.file() ?? '', 'utf8').catch(() => '');
  return text
    .split('\n')
    .filter(line => line.includes('"type":"user"'))
    .map(line => (JSON.parse(line) as { message: { content: { text: string }[] } }).message.content[0]?.text ?? '');
};
/** The same, with the text of a message file it was pointed at. */
const whole = async (line: string): Promise<string> => {
  const path = /(\/\S+\.md)/u.exec(line)?.[1];
  return path === undefined ? line : `${line} [FILE] ${await readFile(path, 'utf8').catch(() => 'cannot be read')}`;
};

const titles = new Map<string, string>();
const makeTask = async (title: string): Promise<string> => {
  const made = await fy('owner', 'task', 'new', title, '--kind', 'feature', '--ask', `${title}, please.`, '--ask-source', 'the owner', '--assignee', TALK_FERRET, '--json');
  if (made.code !== 0) say('TASK NEW RED', made.err);
  const made_ = (JSON.parse(made.out) as { task: { id: string } }).task.id;
  titles.set(made_, title);
  return made_;
};
const raiseBuild = async (title: string, detail: string, task?: string): Promise<string> => {
  const file = join(world.daemon.home, `../item-${title.replace(/\W/gu, '-')}.yaml`);
  await writeFile(
    file,
    JSON.stringify({
      newTopic: `${title} topic`,
      title,
      type: 'choice',
      about: `You asked: ${title}?`,
      where: 'Not yet. The clock shows small grey numbers today.',
      need: 'not-needed',
      tabs: 'not-needed',
      options: [
        { label: 'Build it', detail },
        { label: 'No', detail: 'Leave the clock as it is.' },
      ],
      recommended: 'Build it',
      why: 'It is small.',
      after: 'Build it: I change it. No: nothing changes.',
      ...(task === undefined ? {} : { links: { tasks: [task], artifacts: [] } }),
    }),
  );
  const added = await fy('ferret', 'agenda', 'add', '--file', file);
  if (added.code !== 0) say('ADD RED', added.err + added.out);
  say('item raised', added.out);
  return /A\d+/u.exec(added.out)?.[0] ?? '';
};
const open = async (title: string): Promise<void> => {
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
  await page.locator('[data-ask]').first().waitFor({ timeout: 90_000 });
  await sleep(1_500);
  const later = page.getByRole('button', { name: 'Not now' });
  for (let i = 0; i < 3 && (await later.count()) > 0; i += 1) await later.first().click({ timeout: 3_000 }).catch(() => undefined);
  await page.locator('[data-ask]', { hasText: title }).first().click();
  await page.locator('[data-ask-page]').first().waitFor({ timeout: 30_000 });
  await sleep(1_500);
};
const buttons = async (): Promise<string[]> =>
  await page.locator('[data-ask-page] [data-answer]').evaluateAll(all =>
    all.map(b => `${(b as HTMLElement).innerText.replace(/\s+/gu, ' ')}${(b as HTMLButtonElement).disabled ? ' (off)' : ''}`),
  );
const screenSays = async (): Promise<string> => (await page.locator('[data-ask-page]').first().innerText().catch(() => 'no item page')).slice(0, 900);
const BOX = '[data-ask-page] [data-ask-reply] textarea, [data-ask-page] [data-ask-reply] [contenteditable="true"], [data-ask-page] [data-ask-reply] [role="textbox"]';
const plan = (decisions: string): string =>
  ['Goal', 'Done when', 'Not doing', 'Built check', 'Decisions', 'Approach', 'Risk', 'Fits with the open work']
    .map(n => `## ${n}\n\n${n === 'Done when' ? '- G1: the clock shows big numbers' : n === 'Built check' ? '- run: bun test (proves G1)' : n === 'Decisions' ? decisions : n === 'Fits with the open work' ? 'nothing fits: a clock of its own' : 'The clock shows big numbers.'}\n`)
    .join('\n');
const writePlan = async (task: string, decisions: string) => {
  const file = join(world.daemon.home, `../plan-${task}.md`);
  await writeFile(file, plan(decisions));
  return await fy('ferret', 'task', 'spec', task, '--file', file);
};
const triage = async (task: string, size: string) =>
  await fy('ferret', 'task', 'triage', task, '--kind', 'make', '--size', size, '--risk', 'low', '--loop', 'yes', '--loop-why', 'a second look');
type Shown = { task: { wentBack?: string; work?: { stage?: string; spec?: { approved?: unknown; version?: number } }; history?: { type: string; text?: string; from?: string; to?: string; reason?: string | null; actor?: { name?: string; kind: string } }[] } };
const facts = async (task: string): Promise<string> => {
  const shown = await fy('owner', 'task', 'show', task, '--json');
  const t = (JSON.parse(shown.out) as Shown).task;
  return JSON.stringify({ stage: t.work?.stage, yes: t.work?.spec?.approved !== undefined, card: t.wentBack ?? '-', story: (t.history ?? []).filter(e => e.type === 'staged' || (e.text ?? '').startsWith('still open')).slice(-4).map(e => e.type === 'staged' ? `${e.from}>${e.to} by ${e.actor?.name ?? e.actor?.kind}: ${e.reason}` : e.text) });
};
const stage = async (label: string, task: string, to: string, reason: string) => {
  const r = await fy('ferret', 'task', 'stage', task, to, '--reason', reason);
  say(`${label}: ferret says ${to} rc ${r.code}`, r.err + r.out);
};
/** Every open item of the owner's that is about this task, by its title. */
const waiting = async (task: string): Promise<{ id: string; title: string; etag: string }[]> => {
  const token = (await readFile(join(world.daemon.home, 'state', 'gate', 'admin-token'), 'utf8')).trim();
  const listed = await fetch(`${world.daemon.url}/v1/agenda/asks?state=open&limit=100`, { headers: { authorization: `Bearer ${token}`, 'x-ferretry-client': 'cli' } });
  const text = await listed.text();
  if (!listed.ok) { say('ASKS RED', `${listed.status} ${text}`); return []; }
  const rows = (Object.values(JSON.parse(text) as Record<string, unknown>).find(Array.isArray) ?? []) as { id: string; title: string; version?: number; tasks?: string[]; about?: unknown }[];
  const name = titles.get(task) ?? task;
  return rows.filter(row => JSON.stringify(row).includes(task) || JSON.stringify(row).includes(name)).map(row => ({ id: row.id, title: row.title, etag: `${row.id}.v${row.version ?? 1}` }));
};
const card = async (task: string, file: string): Promise<string> => {
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/board`);
  const line = page.locator(`[data-task="${task}"]`).first();
  await line.waitFor({ timeout: 60_000 }).catch(() => undefined);
  await sleep(1_500);
  await line.scrollIntoViewIfNeeded().catch(() => undefined);
  await page.screenshot({ path: `/tmp/flor93/${file}.jpg`, type: 'jpeg', quality: 78 });
  return (await line.innerText().catch(() => 'the card is not on the page')).slice(0, 400);
};

beforeAll(async () => {
  world = await startWorld({ seed: 11, talk: true, board: false });
  for (const path of await filesUnder(world.daemon.home))
    if (path.endsWith('talk-token')) token = /fys_[A-Za-z0-9_-]{43}/u.exec(await readFile(path, 'utf8').catch(() => ''))?.[0] ?? token;
  say('the ferret has its own credential', token !== '' ? 'yes' : 'NO');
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
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).first().click({ timeout: 10_000 }).catch(() => undefined);
  await sleep(2_000);
});
afterAll(async () => {
  await context?.close().catch(() => undefined);
  await world?.stop();
});


await mkdir('/tmp/flor93', { recursive: true });
const LOOPS = process.env.FLOR_LOOPS === 'on';
test.skipIf(LOOPS)('1: done, back, forward again: a task that is no deed', async () => {
  const task = await makeTask('Big clock numbers');
  say('1 triage', (await triage(task, 'small')).code);
  await stage('1a', task, 'done', 'it is finished');
  await stage('1b', task, 'spec', 'triaged');
  const p = await writePlan(task, '- the numbers are big (owner)');
  say(`1 plan rc ${p.code}`, p.err + p.out);
  say('1 waits for the owner', (await waiting(task)).map(each => each.title));
  await stage('1c not yet', task, 'work', 'I want to begin');
  const yes = await fy('owner', 'task', 'approve', task);
  say(`1 the owner says yes rc ${yes.code}`, yes.err + yes.out);
  await stage('1d', task, 'done', 'it is finished');
  say('1 then', await facts(task));
  await stage('1e back', task, 'work', 'the wrong folder');
  say('1 then', await facts(task));
  say('1 the card on the phone', await card(task, 'back'));
  await stage('1f again', task, 'done', 'now it is finished');
  say('1 then', await facts(task));
  say('1 the owner is asked', (await waiting(task)).map(each => each.title));
  say('1 the card on the phone', await card(task, 'again'));
  await stage('1g back with a long reason', task, 'work', 'the numbers were made big in the folder of the kitchen clock and not in the one of the hall clock, so the hall clock still shows the small ones, and the test that looks at them was run in the wrong place as well, which is why it was green');
  say('1 long reason', await card(task, 'long'));
  await page.emulateMedia({ colorScheme: 'dark' });
  say('1 dark', await card(task, 'dark'));
  await page.emulateMedia({ colorScheme: 'light' });
});
test.skipIf(LOOPS)('2: a deed is not done twice on one yes', async () => {
  const task = await makeTask('Delete the old shed photos');
  const t = await fy('ferret', 'task', 'triage', task, '--kind', 'act', '--size', 'small', '--risk', 'medium');
  say(`2 triage act rc ${t.code}`, t.err + t.out);
  await stage('2a', task, 'spec', 'triaged');
  const file = join(world.daemon.home, `../act-${task}.md`);
  await writeFile(file, '## Goal\n\nThe old shed photos are gone.\n\n## Preconditions\n\nA copy is kept.\n\n## Steps\n\n1. Delete the photos of the old shed. Undo: put the copy back.\n\n## Abort if\n\nThere is no copy.\n');
  const p = await fy('ferret', 'task', 'spec', task, '--file', file);
  say(`2 plan rc ${p.code}`, p.err + p.out);
  say('2 waits for the owner', (await waiting(task)).map(each => each.title));
  const yes = await fy('owner', 'task', 'approve', task);
  say(`2 the owner says yes rc ${yes.code}`, yes.err + yes.out);
  await stage('2b', task, 'done', 'the photos are deleted');
  await stage('2b again', task, 'done', 'the photos are deleted');
  const look = await waiting(task);
  say('2 the owner has', look.map(each => each.title));
  for (const each of look) {
    const a = await fy('owner', 'topic', 'agenda', 'answer', each.id, '--etag', each.etag, '--choice', 'accept');
    say(`2 accept rc ${a.code}`, a.err + a.out);
  }
  await sleep(3_000);
  say('2 then', await facts(task));
  await stage('2c back to work', task, 'work', 'some photos are still there');
  await stage('2d parked first', task, 'parked', 'later');
  await stage('2e from parked to work', task, 'work', 'some photos are still there');
  await stage('2f back to its plan', task, 'spec', 'some photos are still there');
  say('2 then', await facts(task));
  say('2 the owner is asked anew, once', (await waiting(task)).map(each => each.title));
  await stage('2g without the yes', task, 'work', 'it goes on');
  await stage('2g without the yes', task, 'done', 'it is finished');
  await stage('2h', task, 'triage', 'it is another job');
  say('2 the question went with it', (await waiting(task)).map(each => each.title));
  const small = await fy('ferret', 'task', 'triage', task, '--kind', 'act', '--size', 'tiny', '--risk', 'medium');
  say(`2 called tiny now rc ${small.code}`, small.err + small.out);
  await stage('2i', task, 'spec', 'it is the same job after all');
  say('2 one question again', (await waiting(task)).map(each => each.title));
  const again = await fy('owner', 'task', 'approve', task);
  say(`2 the owner says yes again rc ${again.code}`, again.err + again.out);
  say('2 at the end', await facts(task));
});
test.skipIf(!LOOPS)('3: an old review does not carry new work', async () => {
  say('3 plugins', (await readFile(join(world.daemon.home, 'config', 'plugins.yaml'), 'utf8')));
  const task = await makeTask('Round map corners');
  const tr = await triage(task, 'small');
  say(`3 triage rc ${tr.code}`, tr.err + tr.out);
  const pl = await fy('owner', 'plugin', 'list');
  say('3 plugins live', (pl.err + pl.out).split('\n').filter(l => /loops|work/u.test(l)));
  const rs = await fy('ferret', 'round', 'start', task, '--folder', '/tmp', '--builder', 'a', '--reviewer', 'b');
  say(`3 round start rc ${rs.code}`, rs.err + rs.out);
  const lp = await readFile(join(world.daemon.home, 'state', 'board', 'loops.json'), 'utf8').catch(e => String(e));
  say('3 loops.json', lp);
  await stage('3a', task, 'spec', 'triaged');
  const p = await writePlan(task, '- the corners are round (owner)');
  say(`3 plan rc ${p.code}`, p.err.slice(0, 400) + p.out);
  await fy('owner', 'task', 'approve', task);
  await stage('3b nobody looked', task, 'built', 'it is built');
  // The rounds write this row when a reviewer passes the plan's version.
  const marks = join(world.daemon.home, 'state', 'board', 'reviews.json');
  await writeFile(marks, JSON.stringify({ format: 1, tasks: { [task]: { specVersion: 1, sha: 'a'.repeat(40), at: new Date().toISOString() } } }));
  await stage('3c after the pass', task, 'built', 'a review passed');
  await stage('3d back', task, 'work', 'the wrong folder');
  await stage('3e on the old pass', task, 'built', 'it is built');
  say('3 the owner is asked', (await waiting(task)).map(each => each.title));
  await writeFile(marks, JSON.stringify({ format: 1, tasks: { [task]: { specVersion: 1, sha: 'b'.repeat(40), at: new Date().toISOString() } } }));
  await stage('3f after a new pass', task, 'built', 'a review passed the new work');
  say('3 then', await facts(task));
});
