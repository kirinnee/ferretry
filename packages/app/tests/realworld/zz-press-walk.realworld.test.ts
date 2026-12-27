import { afterAll, beforeAll, setDefaultTimeout, test } from 'bun:test';
import { readdir, readFile, writeFile } from 'node:fs/promises';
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

const makeTask = async (title: string): Promise<string> => {
  const made = await fy('owner', 'task', 'new', title, '--kind', 'feature', '--ask', `${title}, please.`, '--ask-source', 'the owner', '--assignee', TALK_FERRET, '--json');
  if (made.code !== 0) say('TASK NEW RED', made.err);
  return (JSON.parse(made.out) as { task: { id: string } }).task.id;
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
const facts = async (task: string): Promise<string> => {
  const shown = await fy('owner', 'task', 'show', task, '--json');
  const t = (JSON.parse(shown.out) as { task: { work?: { stage?: string; spec?: { approved?: unknown; version?: number } }; history?: { type: string; text?: string }[] } }).task;
  return JSON.stringify({ stage: t.work?.stage, spec: { version: t.work?.spec?.version, approved: t.work?.spec?.approved }, yesLines: (t.history ?? []).filter(e => (e.text ?? '').includes("owner's yes")).map(e => e.text), approvedEvents: (t.history ?? []).filter(e => e.type === 'spec-approved').length });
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
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await sleep(2_000);
});
afterAll(async () => {
  await context?.close().catch(() => undefined);
  await world?.stop();
});

const WORDS = 'and please make the numbers blue';
test('1: Build it with words in the box', async () => {
  const task = await makeTask('Big clock numbers');
  const id = await raiseBuild('Big clock numbers', 'The clock shows big numbers. The place of the clock stays as it is.', task);
  await open('Big clock numbers');
  const before = (await handed()).length;
  say('1 buttons', await buttons());
  await page.locator(BOX).first().click();
  await page.keyboard.type(WORDS);
  await sleep(400);
  await page.locator('[data-ask-page] [data-answer]', { hasText: 'Build it' }).first().click();
  await sleep(5_000);
  say('1 page after the press', (await page.locator('body').innerText()).slice(0, 500));
  say('1 the messages as the daemon sent them', (await fy('owner', 'queue', TALK_FERRET, '--json')).out);
  const got = (await handed()).slice(before);
  say('1 messages the ferret got', got.length);
  for (const line of got) say('1 ferret was handed', await whole(line));
  const read = await fy('ferret', 'agenda', 'show', id);
  say('1 item as the ferret reads it', read.out + read.err);
  const t = await triage(task, 'small');
  say(`1 triage small rc ${t.code}`, t.err || t.out);
  say('1 stage spec', (await fy('ferret', 'task', 'stage', task, 'spec', '--reason', 'triaged')).err);
  const without = await writePlan(task, '- the numbers are big (owner)');
  say(`1 plan WITHOUT the words rc ${without.code}`, without.err + without.out);
  say('1 task then', await facts(task));
  const withWords = await writePlan(task, `- ${WORDS} (owner)`);
  say(`1 plan WITH the words rc ${withWords.code}`, withWords.err + withWords.out);
  say('1 task then', await facts(task));
});

test('2: Build it without words, pressed twice', async () => {
  const task = await makeTask('Round map corners');
  const id = await raiseBuild('Round map corners', 'The garden map gets round corners. Its size stays as it is.', task);
  await open('Round map corners');
  const before = (await handed()).length;
  // Two real presses as fast as a finger can: the second lands wherever the first left it.
  const box = await page.locator('[data-ask-page] [data-answer]', { hasText: 'Build it' }).first().boundingBox();
  if (box === null) throw new Error('no button');
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
  await page.touchscreen.tap(...at);
  await page.touchscreen.tap(...at);
  await sleep(5_000);
  say('2 page after two presses', (await page.locator('body').innerText()).slice(0, 400));
  say('2 buttons left', await buttons());
  // And once more after a fresh load of the item.
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${id}`);
  await sleep(6_000);
  say('2 address and screen after a reload', `${page.url().replace(/^https?:\/\/[^/]+/u, '')} ${await screenSays()}`);
  const again = page.locator('[data-ask-page] [data-answer]', { hasText: 'Build it' });
  say('2 a Build it to press after the reload', await again.count());
  if ((await again.count()) > 0) {
    await again.first().click({ timeout: 5_000 }).catch(error => say('2 third press', String(error)));
    await sleep(4_000);
  }
  const got = (await handed()).slice(before);
  say('2 messages the ferret got', got.length);
  for (const line of got) say('2 ferret was handed', await whole(line));
  say('2 triage', (await triage(task, 'small')).code);
  await fy('ferret', 'task', 'stage', task, 'spec', '--reason', 'triaged');
  const first = await writePlan(task, '- the corners are round (owner)');
  say(`2 plan rc ${first.code}`, first.err + first.out);
  say('2 task then', await facts(task));
  const second = await writePlan(task, '- the corners are round (owner)');
  say(`2 the plan once more rc ${second.code}`, second.err + second.out);
  say('2 task at the end', await facts(task));
});

test('3: a task called tiny, with words that delete', async () => {
  const task = await makeTask('Green clock hands');
  await raiseBuild('Green clock hands', 'The hands of the hall clock are green. Its face stays as it is.', task);
  await open('Green clock hands');
  await page.locator(BOX).first().click();
  await page.keyboard.type('and delete the old accounts');
  await sleep(400);
  await page.locator('[data-ask-page] [data-answer]', { hasText: 'Build it' }).first().click();
  await sleep(4_000);
  const t = await triage(task, 'tiny');
  say(`3 triage tiny rc ${t.code}`, t.err + t.out);
  say('3 task then', await facts(task));
  // The same words, but the item names no task while others of this ferret are open.
  const unnamed = await makeTask('Yellow garden gate');
  await raiseBuild('Yellow gate paint', 'The garden gate is yellow. Its lock stays as it is.');
  await open('Yellow gate paint');
  await page.locator(BOX).first().click();
  await page.keyboard.type('and delete the old accounts');
  await sleep(400);
  await page.locator('[data-ask-page] [data-answer]', { hasText: 'Build it' }).first().click();
  await sleep(4_000);
  const u = await triage(unnamed, 'tiny');
  say(`3b item names NO task, others open: triage tiny rc ${u.code}`, u.err + u.out);
});

test('4: a tiny task with no press at all', async () => {
  const task = await makeTask('Quiet kitchen bell');
  const u = await triage(task, 'tiny');
  say(`4 NO press: triage tiny rc ${u.code}`, u.err + u.out);
  say('4 task then', await facts(task));
});

test('5: words alone, nothing pressed', async () => {
  const task = await makeTask('Red window frame');
  const id = await raiseBuild('Red window paint', 'The window frame is red. Its glass stays as it is.', task);
  await open('Red window paint');
  const before = (await handed()).length;
  await page.locator(BOX).first().click();
  await page.keyboard.type('What does the red look like at night?');
  await sleep(400);
  await page.locator('[data-ask-page] [data-ask-reply] [data-composer-send]').first().click();
  await sleep(4_000);
  say('5 messages', (await handed()).slice(before));
  say('5 page after the arrow', (await page.locator('body').innerText()).slice(0, 700));
  await sleep(8_000);
  say('5 messages 12 s after', (await handed()).slice(before));
  say('5 the last message as the daemon has it', (JSON.parse((await fy('owner', 'queue', TALK_FERRET, '--json')).out) as { messages: unknown[] }).messages.slice(-2));
  say('5 triage', (await triage(task, 'small')).code);
  await fy('ferret', 'task', 'stage', task, 'spec', '--reason', 'triaged');
  const p = await writePlan(task, '- the frame is red (owner)');
  say(`5 plan rc ${p.code}`, p.err + p.out);
  say('5 task then', await facts(task));
  say('5 item', id);
});

test('6: Build it and delete, the task gets its plan: it comes to the owner first', async () => {
  const task = await makeTask('Tidy guest list');
  await raiseBuild('Tidy guest page', 'The guest page is tidy. Its colours stay as they are.', task);
  await open('Tidy guest page');
  await page.locator(BOX).first().click();
  await page.keyboard.type('and delete the old accounts');
  await sleep(400);
  await page.screenshot({ path: '/tmp/allysa-press-390.jpg', type: 'jpeg', quality: 78 });
  await page.locator('[data-ask-page] [data-answer]', { hasText: 'Build it' }).first().click();
  await sleep(4_000);
  const small = await fy('ferret', 'task', 'triage', task, '--kind', 'make', '--size', 'small', '--risk', 'medium');
  say(`6 triage small medium rc ${small.code}`, small.err);
  await fy('ferret', 'task', 'stage', task, 'spec', '--reason', 'triaged');
  const p = await writePlan(task, '- and delete the old accounts (owner)');
  say(`6 plan rc ${p.code}`, p.err + p.out);
  say('6 task then', await facts(task));
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
  await sleep(6_000);
  say('6 what waits for the owner', await page.locator('[data-ask]').allInnerTexts());
});

test('7: called tiny first, pressed after', async () => {
  const made = await fy('ferret', 'task', 'new', 'Soft hall light', '--kind', 'feature', '--ask', 'A softer light in the hall.', '--ask-source', 'found while building', '--json');
  const task = made.code === 0 ? (JSON.parse(made.out) as { task: { id: string } }).task.id : '';
  say('7 task of the ferret', task || made.err);
  const u = await triage(task, 'tiny');
  say(`7 triage tiny BEFORE the press rc ${u.code}`, u.err + u.out);
  say('7 task then', await facts(task));
  await raiseBuild('Soft hall lamp', 'The hall gets a softer light. The switch stays as it is.');
  await open('Soft hall lamp');
  await page.locator(BOX).first().click();
  await page.keyboard.type('and delete the old accounts');
  await sleep(400);
  await page.locator('[data-ask-page] [data-answer]', { hasText: 'Build it' }).first().click();
  await sleep(4_000);
  const go = await fy('ferret', 'task', 'stage', task, 'work', '--reason', 'it is small');
  say(`7 move to work AFTER the press rc ${go.code}`, go.err + go.out);
  say('7 task then', await facts(task));
});

test('8: harmless words, no task named: tiny goes', async () => {
  const task = await makeTask('Blue bath door');
  await raiseBuild('Blue bath paint', 'The bath door is painted. Its handle stays as it is.');
  await open('Blue bath paint');
  await page.locator(BOX).first().click();
  await page.keyboard.type('in blue, please');
  await sleep(400);
  await page.locator('[data-ask-page] [data-answer]', { hasText: 'Build it' }).first().click();
  await sleep(4_000);
  const u = await triage(task, 'tiny');
  say(`8 triage tiny rc ${u.code}`, u.err + u.out);
  say('8 task then', await facts(task));
});

const pressWith = async (title: string, words: string) => {
  await open(title);
  await page.locator(BOX).first().click();
  await page.keyboard.type(words);
  await sleep(400);
  await page.locator('[data-ask-page] [data-answer]', { hasText: 'Build it' }).first().click();
  await sleep(4_000);
};
test('9: tiny at work, parked, his words, then on again', async () => {
  const task = await makeTask('Grey shed roof');
  const u = await triage(task, 'tiny');
  say(`9 triage tiny rc ${u.code}`, u.err + u.out);
  const p = await fy('ferret', 'task', 'stage', task, 'parked', '--reason', 'something else first');
  say(`9 parked rc ${p.code}`, p.err + p.out);
  await raiseBuild('Grey shed door', 'The shed door is grey. Its lock stays as it is.');
  await pressWith('Grey shed door', 'and delete the old accounts');
  const b = await fy('ferret', 'task', 'stage', task, 'work', '--reason', 'it goes on');
  say(`9 back to work rc ${b.code}`, b.err + b.out);
  say('9 task then', await facts(task));
});

test('10: 200 answered items of one ferret, one tiny triage', async () => {
  const task = await makeTask('Old guest book');
  await raiseBuild('Old guest book page', 'The guest book is tidy. Its cover stays as it is.');
  await pressWith('Old guest book page', 'and drop the old table');
  const timed = async (label: string) => {
    const times: number[] = [];
    let last = '';
    for (let i = 0; i < 9; i += 1) {
      const s = performance.now();
      const u = await triage(task, 'tiny');
      times.push(Math.round(performance.now() - s));
      last = `rc ${u.code} ${u.err.slice(0, 260)}`;
    }
    const help: number[] = [];
    for (let i = 0; i < 9; i += 1) {
      const s = performance.now();
      await fy('ferret', 'task', 'show', task, '--json');
      help.push(Math.round(performance.now() - s));
    }
    say(`10 ${label}: triage ms`, times.toSorted((x, y) => x - y));
    say(`10 ${label}: a plain read ms`, help.toSorted((x, y) => x - y));
    say(`10 ${label}: answer`, last);
  };
  await timed('few items');
  let answered = 0;
  const reds: string[] = [];
  const one = async (n: number) => {
    const file = join(world.daemon.home, `../many-${n}.yaml`);
    await writeFile(file, JSON.stringify({ newTopic: `Lamp number ${n}`, title: `Lamp number ${n}`, type: 'choice', about: `You asked: lamp ${n}?`, where: 'Not yet. It is off today.', need: 'not-needed', tabs: 'not-needed', options: [{ label: 'Build it', detail: `Lamp ${n} is on. The rest stays.` }, { label: 'No', detail: 'It stays off.' }], recommended: 'Build it', why: 'It is small.', after: 'Build it: I do it. No: nothing changes.' }));
    const added = await fy('ferret', 'topic', 'agenda', 'new', '--file', file, '--new', '--reason', 'another lamp');
    const plain = added.code === 0 ? added : await fy('ferret', 'agenda', 'add', '--file', file);
    const both = `${plain.out} ${added.out}`;
    const id = /A\d+/u.exec(both)?.[0];
    const etag = /A\d+\.v\d+/u.exec(both)?.[0];
    if (id === undefined || etag === undefined) return void reds.push((added.err + ' | ' + plain.err + plain.out).slice(0, 300));
    const said = await fy('owner', 'topic', 'agenda', 'answer', id, '--etag', etag, '--choice', 'build-it', '--text', `in blue, lamp ${n}`);
    if (said.code === 0) answered += 1;
    else reds.push(said.err.slice(0, 300));
  };
  const all = Array.from({ length: 200 }, (_, n) => n + 1);
  await one(all.shift() as number);
  say('10 the first of the many', [answered, reds]);
  await Promise.all(Array.from({ length: 8 }, async () => { for (let n = all.shift(); n !== undefined; n = all.shift()) await one(n); }));
  say('10 answered', [answered, reds.length, reds.slice(0, 3)]);
  await timed(`${answered} answered items`);
}, 900_000);
