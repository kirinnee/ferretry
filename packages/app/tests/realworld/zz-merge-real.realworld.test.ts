
import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { chmod, copyFile, mkdir, readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Page } from 'playwright-core';
import { FakeGithub } from '../../../plugins/pulls/tests/fixtures/fake-github/index.ts';
import { pageSettled } from '../support/browser/index.ts';
import { pullMark } from '@ferretry/core-asks/contract/v2';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';
const shots = process.env.FY_MERGECARD_SHOTS_DIR;
const g = globalThis as never as { __walkFetch?: unknown; __walkGh?: string[]; __walkOrigins?: string[] };
const github = new FakeGithub();
let moved = false;
let slow = false;
const REPO = '/repos/octo-fake/garden';
const SCOPES = 'repo, read:user, user:email, admin:public_key, admin:ssh_signing_key, admin:gpg_key, workflow, read:org, gist, delete_repo, notifications, project, write:packages';
interface Pull { title: string; headRefName: string; state: string; mergeStateStatus: string; red: number; refuse?: string }
const pulls: Record<number, Pull> = {
  50: { title: 'Water the beds by a timer', headRefName: 'feature/timer', state: 'OPEN', mergeStateStatus: 'CLEAN', red: 0 },
  51: { title: 'A stop when it rains', headRefName: 'feature/rain', state: 'OPEN', mergeStateStatus: 'UNSTABLE', red: 1 },
  54: { title: 'Mend the gate', headRefName: 'feature/gate', state: 'OPEN', mergeStateStatus: 'CLEAN', red: 0 },
  55: { title: 'A lid for the well', headRefName: 'feature/lid', state: 'OPEN', mergeStateStatus: 'CLEAN', red: 0 },
  56: { title: 'Water the beds by a timer that also knows the rain, the wind and the day of the week, so nobody has to think of it in the summer, and which tells the ferret in the evening what it did, how long it ran and how much water is left in the well', headRefName: 'feature/a-very-long-name-of-a-branch-that-nobody-wants-to-type-on-a-phone-ever-again', state: 'OPEN', mergeStateStatus: 'CLEAN', red: 0 },
  52: { title: 'Paint the shed', headRefName: 'feature/shed', state: 'OPEN', mergeStateStatus: 'CLEAN', red: 0, refuse: 'At least 1 approving review is required by reviewers with write access.' },
};
const shaOf = (number: number) => (number === 52 && moved ? '53' : String(number)).repeat(20);
const merges: { number: number; body: unknown }[] = [];
github.on('GET', '/user', () => ({ status: 200, body: { id: 4242, login: 'dora-fake', type: 'User' }, headers: { oauthScopes: SCOPES } }) as never);
github.on('GET', '/user/emails', () => ({ status: 200, body: [{ email: '4242+dora-fake@users.noreply.github.com', primary: true, verified: true }] }) as never);
github.on('POST', '/graphql', ({ body }) => {
  const { query, variables } = body as { query: string; variables: { number?: number } };
  const pull = pulls[variables.number ?? 0];
  if (!query.includes('query MergeCard') || pull === undefined) return { status: 200, body: { data: {} } } as never;
  return { status: 200, body: { data: { repository: {
    viewerPermission: 'WRITE', viewerDefaultMergeMethod: 'SQUASH', mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
    pullRequest: { title: pull.title, author: { login: 'alice-fake' }, state: pull.state, isDraft: false, isCrossRepository: false, headRepositoryOwner: { login: 'octo-fake' },
      headRefName: pull.headRefName, headRefOid: shaOf(variables.number!), baseRefName: 'main', changedFiles: 6, additions: 214, deletions: 38, mergeable: 'MERGEABLE',
      mergeStateStatus: pull.mergeStateStatus, reviewDecision: null, isMergeQueueEnabled: false, isInMergeQueue: false } } } } } as never;
});
for (const [key, pull] of Object.entries(pulls)) {
  const number = Number(key);
  const runs = Array.from({ length: 14 }, (_, at) => ({ id: number * 100 + at, name: `check ${at}`, status: 'completed', conclusion: at < pull.red ? 'failure' : 'success', app: { slug: 'github-actions' } }));
  github.set(`${REPO}/commits/${shaOf(number)}/check-runs?per_page=100`, { total_count: runs.length, check_runs: runs });
  github.set(`${REPO}/commits/${shaOf(number)}/status?per_page=100`, { total_count: 0, statuses: [] });
  if (number === 52) {
    github.set(`${REPO}/commits/${'53'.repeat(20)}/check-runs?per_page=100`, { total_count: runs.length, check_runs: runs });
    github.set(`${REPO}/commits/${'53'.repeat(20)}/status?per_page=100`, { total_count: 0, statuses: [] });
  }
  github.on('PUT', `${REPO}/pulls/${number}/merge`, ({ body }) => {
    merges.push({ number, body });
    if (pull.refuse !== undefined) return { status: 405, body: { message: pull.refuse } } as never;
    pull.state = 'MERGED';
    return { status: 200, body: { merged: true, sha: 'e'.repeat(40), message: 'Pull Request successfully merged' } } as never;
  });
}
const hosts = new Set<string>();
g.__walkFetch = async (url: URL, init?: RequestInit) => {
  hosts.add(url.host);
  if (slow && String(init?.body ?? '').includes('MergeCard')) await new Promise(done => setTimeout(done, 2_800));
  return await github.fetch(url, init);
};
const gh = Bun.which('gh') ?? '/nix/store/f2spm7nzf3vcj79zl6lwrw0pr57y86qw-gh-2.106.1/bin/gh';
g.__walkGh = [dirname(realpathSync(gh)), dirname(gh)];

let world: World;
let page: Page;
let desk: Page;
let site = '';
let touches: () => Promise<number> = async () => 0;
const ok = async (method: string, path: string, body?: unknown): Promise<unknown> => {
  const answer = await world.adminCall(method, path, body);
  if (answer.status >= 300) throw new Error(`${method} ${path} answered ${answer.status}: ${answer.text.slice(0, 400)}`);
  return answer.text === '' ? undefined : JSON.parse(answer.text);
};
const shot = async (name: string) => { if (shots !== undefined) await page.screenshot({ path: `${shots}/${name}.png` }); };
const git = (cwd: string, ...args: string[]) => {
  const ran = Bun.spawnSync(['git', '-c', 'user.name=dora', '-c', 'user.email=dora@example.com', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (ran.exitCode !== 0) throw new Error(`git ${args[0]}: ${ran.stderr.toString().slice(0, 200)}`);
};
const transcript = async () => await readFile(world.talk!.transcript.file(), 'utf8');

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  // The stand-in stands in this run's own home too, so an early look of the daemon finds it.
  if (!(process.env.HOME ?? '').startsWith('/tmp/')) throw new Error('this walk needs a home of its own');
  await mkdir(join(process.env.HOME!, '.local/bin'), { recursive: true });
  await copyFile(new URL('./bad-network/fake-claude.sh', import.meta.url).pathname, join(process.env.HOME!, '.local/bin/claude'));
  await chmod(join(process.env.HOME!, '.local/bin/claude'), 0o755);
  world = await startWorld({ seed: 14, talk: true, board: false });
  const folder = join(world.daemon.home, '..', 'work-talk');
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'remote', 'add', 'origin', 'https://github.com/octo-fake/garden.git');
  git(folder, 'commit', '-q', '--allow-empty', '-m', 'first');
  await ok('POST', '/v1/git-accounts/github/token', { token: `ghp_${'a1'.repeat(18)}` });
  const accounts = (await ok('GET', '/v1/git-accounts')) as { id: string; login: string }[];
  const project = (await ok('POST', '/v1/projects', { kind: 'existing-folder', path: folder, name: 'garden' })) as { id?: string; project?: { id: string } };
  const id = project.project?.id ?? project.id;
  console.log('PROJECT', JSON.stringify(project).slice(0, 300), 'ACCOUNT', JSON.stringify(accounts).slice(0, 200));
  const set = await world.adminCall('PUT', `/v1/projects/${id}/accounts`, { accounts: [accounts[0]!.id] });
  console.log('ACCOUNTS SET', set.status, set.text.slice(0, 300));
  const scan = await world.adminCall('GET', `/v1/projects/${id}/repos`);
  console.log('SCAN', scan.status, scan.text.slice(0, 600));
  console.log('LIST', (await world.adminCall('GET', '/v1/projects')).text.slice(0, 600));
  const card = await world.adminCall('GET', `/v1/pulls/${id}/octo-fake~garden/50/merge-box`);
  console.log('CARD AT THE MACHINE', card.status, card.text.slice(0, 700));
  world.talk!.transcript.append([
    ['The timer is done.', '', '%merge:octo-fake/garden#50', '', 'The gate:', '', '%merge:octo-fake/garden#54', '', 'So is the rain stop:', '', '%merge:octo-fake/garden#51', '', 'And the shed:', '', '%merge:octo-fake/garden#52'].join('\n'),
  ]);
  site = world.siteOrigin.replace('127.0.0.1', 'localhost');
  g.__walkOrigins = [site];
  const target = await world.pairTarget();
  const phone = await world.phone();
  ({ page } = phone);
  const cdp = await phone.context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(target.url.replace('127.0.0.1', 'localhost'));
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.locator('[data-first-passkey-add]').first().waitFor({ timeout: 60_000 });
  await page.locator('[data-first-passkey-add]').first().click();
  await page.waitForTimeout(4_000);
  await shot('0-passkey');
  console.log('PASSKEY', JSON.stringify(await page.locator('[data-first-passkey-failure]').allInnerTexts()), page.url());
  touches = async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials.reduce((sum, each) => sum + each.signCount, 0);
  const on = await world.adminCall('PATCH', '/v1/security', { unlockOnOpen: false, stepUpOnActions: true });
  console.log('SECURITY', on.status, on.text.slice(0, 300));
  const quiet = page.locator('[data-step-quiet]').first();
  if ((await quiet.count()) > 0) await quiet.evaluate(button => (button as HTMLElement).click()).catch(() => undefined);
  await page.waitForTimeout(1_000);
  await page.goto(`${site}/d/${encodeURIComponent(world.daemonId)}/ferrets/${encodeURIComponent(TALK_FERRET)}/chat`);
  const second = await world.pairTarget();
  ({ page: desk } = await world.phone());
  await desk.setViewportSize({ width: 1280, height: 844 });
  await desk.goto(second.url.replace('127.0.0.1', 'localhost'));
  await desk.evaluate(fragment => { window.location.hash = fragment; }, second.fragment);
  await pageSettled(desk);
  await desk.getByRole('button', { name: 'Connect' }).click();
  await desk.waitForFunction(() => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null, null, { timeout: 90_000 });
  if (await desk.locator('[data-first-passkey-offer]').isVisible()) await desk.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 }).catch(() => undefined);
  await desk.waitForTimeout(2_000);
  await chat(desk);
}, 600_000);
afterAll(async () => { await world?.stop().catch(() => undefined); });


const chat = async (on: Page) => { await on.goto(`${site}/d/${encodeURIComponent(world.daemonId)}/agenda`); };
const snap = async (on: Page, name: string) => { if (shots !== undefined) await on.screenshot({ path: `${shots}/${name}-${on.viewportSize()?.width}.png` }); };
let round = 0;
const raised: string[] = [];
afterEach(async () => { slow = false; for (const id of raised.splice(0)) { const gone = await world.adminCall('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id }); console.log('CLEAR', id, gone.status, gone.text.slice(0, 160)); }; await page.waitForTimeout(2_500); });
const raise = async (number: number): Promise<string> => {
  round += 1;
  const { title } = pulls[number]!;
  const id = await world.raiseAs!('git-accounts', { kind: 'yesno', title: `Tal wants to merge octo-fake/garden#${number}`,
    why: [`“${title.slice(0, 80)}” in octo-fake/garden#${number}. Only this one merge goes through.`, `- Pull request: octo-fake/garden#${number}`, `- Ferret: ${TALK_FERRET}`, `- Title: “${title}”`, `- Commit: ${shaOf(number)}`].join('\n'),
    urgency: 2, recommendation: 'Check the pull request first.', about: { kind: 'ferret', ref: TALK_FERRET } } as never, `merge-${number}-${round}`, `merge-press:${pullMark('octo-fake/garden', number)}${round}:x`);
  raised.push(id);
  console.log('RAISED', number, id, (await world.adminCall('GET', `/v1/agenda/asks/${id}`)).status);
  return id;
};
const openWindow = async (on: Page) => {
  const modal = on.locator('[data-requests-modal-card]').first();
  const line = on.locator('[data-requests-bar-open]').first();
  const came = await modal.or(line).first().waitFor({ timeout: 60_000 }).then(() => true, () => false);
  await on.waitForTimeout(1_500);
  console.log('WINDOW', on.viewportSize()?.width, 'came', came, 'by itself', await modal.isVisible());
  if (await modal.isVisible()) return modal;
  await line.click({ timeout: 5_000 }).catch(async error => { await snap(on, 'x-no-line'); console.log((await on.locator('body').innerText()).slice(0, 900)); throw error; });
  await modal.waitFor({ timeout: 20_000 });
  return modal;
};
const buttons = async (on: Page, where: string) => JSON.stringify(await on.locator(where).first().evaluate(each => ({ high: innerHeight, buttons: [...each.querySelectorAll('button')].map(button => { const { top, bottom } = button.getBoundingClientRect(); return [button.textContent?.trim(), Math.round(top), Math.round(bottom), button.disabled ? 'held' : 'free']; }) })).catch(error => String(error).slice(0, 160)));
const merge = (on: Page) => on.locator('[data-requests-modal-card] [data-merge-card-button]').first();
const no = (on: Page) => on.locator('[role="dialog"]:has([data-requests-modal]) [data-right-question-answer="No"]').first();
const inSight = async (on: Page) => { const at = await no(on).boundingBox(); return at !== null && at.y >= 0 && at.y + at.height <= 844; };
const closeByNo = async (on: Page) => { await on.waitForTimeout(900); await no(on).click(); await on.locator('[data-requests-modal-card]').first().waitFor({ state: 'detached', timeout: 30_000 }).catch(async error => { await snap(on, 'x-after-no'); console.log((await on.locator('[data-requests-modal]').first().innerText()).slice(0, 600)); throw error; }); };
const state = async (id: string) => { const { status, text } = await world.adminCall('GET', `/v1/agendas/${id}`); const read = JSON.parse(text) as { state?: string; requests?: unknown }; return status === 200 ? { state: read.state, requests: read.requests } : { status, text: text.slice(0, 200) }; };
const itemWith = async (now: string): Promise<string> => {
  const by = async (path: string, body: unknown) => { const { status, text } = await world.adminCall('POST', path, body, TALK_FERRET); if (status >= 300) throw new Error(`${path} ${status} ${text.slice(0, 300)}`); return (JSON.parse(text) as { id: string }).id; };
  const topic = await by('/v1/topics', { topic: { title: now.startsWith('The gate') ? 'A gate for the garden' : 'Nobody falls into the well', premise: now.startsWith('The gate') ? 'The gate shuts by itself.' : 'The well has a lid of oak.', context: '', tabs: [] } });
  return await by('/v1/agendas', { item: { topic, title: now.startsWith('The gate') ? 'The gate can go in' : 'A lid of oak for the well', type: 'got-it', overview: [{ label: 'You wanted', text: 'A gate that shuts' }], now, after: 'Then it is in, and I tell you.', tabs: [{ id: 'merge', 'from-request': 'waiting' }] } });
};
const item = async (on: Page, id: string) => { await on.goto(`${site}/d/${encodeURIComponent(world.daemonId)}/agenda/${encodeURIComponent(TALK_FERRET)}/${id}`); };

test('1 while the box reads GitHub, No is in reach', async () => {
  await chat(page);
  slow = true;
  await raise(51);
  await openWindow(page);
  console.log('1 READING', await buttons(page, '[role="dialog"]:has([data-requests-modal])'));
  await snap(page, '1-reading');
  const seen = await inSight(page);
  slow = false;
  await merge(page).waitFor({ timeout: 40_000 });
  await page.waitForTimeout(900);
  console.log('1 READ', await buttons(page, '[role="dialog"]:has([data-requests-modal])'));
  await snap(page, '1-read');
  expect([seen, await inSight(page)]).toEqual([true, true]);
  await closeByNo(page);
  expect(merges).toEqual([]);
});
test('2 beside a long pull request No is in reach', async () => {
  await raise(56);
  await openWindow(page);
  await merge(page).waitFor({ timeout: 40_000 });
  await page.waitForTimeout(900);
  console.log('2 LONG', await buttons(page, '[role="dialog"]:has([data-requests-modal])'), 'NO IN SIGHT', await inSight(page), 'WIDE', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await snap(page, '2-long');
  await no(page).scrollIntoViewIfNeeded();
  await snap(page, '2-long-no');
  await closeByNo(page);
  expect(merges).toEqual([]);
});
test('3 the head moves while the window is open: the tap meant for Merge merges nothing', async () => {
  await raise(52);
  await openWindow(page);
  await merge(page).waitFor({ timeout: 40_000 });
  await page.waitForTimeout(1_500);
  console.log('3 BEFORE', await buttons(page, '[role="dialog"]:has([data-requests-modal])'));
  moved = true;
  const fresh = page.locator('[data-requests-modal-card]').getByRole('button', { name: 'Show the new version' });
  await fresh.waitFor({ timeout: 150_000 });
  const at = (await fresh.boundingBox())!;
  await snap(page, '3-moved');
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await page.waitForTimeout(120);
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await page.waitForTimeout(1_500);
  console.log('3 AFTER TWO TAPS', await buttons(page, '[role="dialog"]:has([data-requests-modal])'), 'MERGES', merges.length, 'DIALOG', await page.locator('[data-step-up-confirm]').count());
  await snap(page, '3-after');
  expect([merges.length, await page.locator('[data-step-up-confirm]').count()]).toEqual([0, 0]);
  await closeByNo(page);
});
test('4 the passkey stands over the window, Escape puts off only it, and the other device closes by itself', async () => {
  await chat(desk);
  await raise(50);
  await openWindow(page);
  await openWindow(desk);
  await merge(page).waitFor({ timeout: 40_000 });
  await merge(desk).waitFor({ timeout: 40_000 });
  await desk.evaluate(() => {
    const w = window as never as { __said: string[] };
    w.__said = []; (w as never as { __t0: number }).__t0 = performance.now();
    new MutationObserver(() => { const said = /[^.\n]*(could not|couldn.t|did not|went wrong)[^.\n]*/iu.exec(document.body.innerText)?.[0]; if (said !== undefined && !w.__said.some(each => each.startsWith(said))) w.__said.push(said + ' [second ' + Math.round((performance.now() - (w as never as { __t0: number }).__t0) / 1000) + ', asks to confirm: ' + String(/confirm it.s you/iu.test(document.body.innerText)) + ']'); }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await page.waitForTimeout(66_000);
  await snap(page, '4-window');
  await snap(desk, '4-window');
  const before = await touches();
  await merge(page).click();
  const sure = page.locator('[data-step-up-confirm]').first();
  await sure.waitFor({ timeout: 15_000 }).catch(async error => { await snap(page, 'x-no-passkey'); throw error; });
  await page.waitForTimeout(500);
  const on = await sure.evaluate(each => { const { left, top, width, height } = each.getBoundingClientRect(); const hit = document.elementFromPoint(left + width / 2, top + height / 2); return { over: hit !== null && each.contains(hit), focus: document.querySelector('[data-step-up-dialog]')?.contains(document.activeElement) === true }; });
  await snap(page, '4-passkey');
  await page.keyboard.press('Escape');
  await sure.waitFor({ state: 'detached', timeout: 10_000 });
  await page.waitForTimeout(800);
  console.log('4 PASSKEY', JSON.stringify(on), 'AFTER ESCAPE window', await page.locator('[data-requests-modal-card]').count(), await buttons(page, '[role="dialog"]:has([data-requests-modal])'), 'MERGES', merges.length, 'TOUCHES', before, '->', await touches());
  console.log('4 SAYS', JSON.stringify((await page.locator('[data-requests-modal]').first().innerText()).slice(0, 500)));
  await snap(page, '4-escaped');
  expect([on, await page.locator('[data-requests-modal-card]').count(), merges.length, await touches()]).toEqual([{ over: true, focus: true }, 1, 0, before] as never);
  await page.waitForTimeout(700);
  await page.locator('[data-requests-modal-card] [data-merge-card]').getByRole('button').last().click();
  await sure.waitFor({ timeout: 15_000 });
  await sure.click();
  await page.locator('[data-requests-modal-card]').first().waitFor({ state: 'detached', timeout: 40_000 }).catch(async error => { await snap(page, 'x-still-open'); console.log((await page.locator('[data-requests-modal]').first().innerText()).slice(0, 600)); throw error; });
  await desk.locator('[data-requests-modal-card]').first().waitFor({ state: 'detached', timeout: 40_000 }).catch(async error => { await snap(desk, 'x-desk-open'); console.log((await desk.locator('[data-requests-modal]').first().innerText()).slice(0, 600)); throw error; });
  await desk.waitForTimeout(1_500);
  const said = await desk.evaluate(() => (window as never as { __said: string[] }).__said);
  console.log('4 MERGED', JSON.stringify(merges), 'TOUCHES', before, '->', await touches(), 'THE OTHER DEVICE SAID', JSON.stringify(said));
  await snap(desk, '4-other-after');
  expect([merges.map(each => each.number), await touches(), said]).toEqual([[50], before + 1, []] as never);
});
test('5 on an item: Merge stands at the bottom with No, one press merges and says Allowed', async () => {
  await raise(54);
  const id = await itemWith('The gate is made and checked.\n\nMerge it, and it goes in.');
  for (const on of [desk, page]) {
    await item(on, id);
    await on.locator('[data-dock-request] button').first().waitFor({ timeout: 60_000 }).catch(async error => { await snap(on, 'x-no-dock'); console.log((await on.locator('body').innerText()).slice(0, 1200)); throw error; });
    await on.locator('[data-merge-card="ready"]').first().waitFor({ timeout: 40_000 });
    await on.waitForTimeout(1_200);
    console.log('5 BOTTOM', on.viewportSize()?.width, await buttons(on, '[data-dock-request]'), 'IN THE BOX', await on.locator('[data-merge-card] button').allInnerTexts());
    await snap(on, '5-item');
  }
  const bottom = page.locator('[data-dock-request]').getByRole('button', { name: 'Merge octo-fake/garden#54' });
  const had = merges.length;
  const lookAt = page.locator('[data-dock-request] [data-request-look]');
  if (await lookAt.isVisible()) { await lookAt.click(); await page.waitForTimeout(2_000); }
  await bottom.click();
  const sure = page.locator('[data-step-up-confirm]').first();
  if (await sure.waitFor({ timeout: 5_000 }).then(() => true, () => false)) await sure.click();
  for (let wait = 0; wait < 40 && merges.length === had; wait += 1) await page.waitForTimeout(500);
  for (let wait = 0; wait < 30 && (await state(id)).state === 'open'; wait += 1) await page.waitForTimeout(500);
  console.log('5 MERGES', JSON.stringify(merges.slice(had)), 'ITEM', JSON.stringify(await state(id)));
  for (const on of [page, desk]) { console.log('5 AFTER', on.viewportSize()?.width, new URL(on.url()).pathname.split('/').slice(3).join('/'), JSON.stringify(await on.locator('[data-item-request]').allInnerTexts())); await snap(on, '5-after'); }
  expect((await state(id)).state).not.toBe('open');
  expect(merges.slice(had)).toEqual([{ number: 54, body: { sha: shaOf(54), merge_method: 'squash' } }] as never);
});
test('6 merged elsewhere: the request on the item is over and the item stays', async () => {
  await raise(55);
  const id = await itemWith('The lid is made.\n\nMerge it, and it goes on.');
  await item(desk, id);
  await desk.locator('[data-dock-request] button').first().waitFor({ timeout: 60_000 });
  pulls[55]!.state = 'MERGED';
  await desk.reload();
  await desk.waitForTimeout(12_000);
  console.log('6 AT GITHUB', JSON.stringify(await state(id)), await buttons(desk, '[data-dock-request]'), JSON.stringify(await desk.locator('[data-item-request]').allInnerTexts()));
  await snap(desk, '6-elsewhere');
});
test('7 what the ferret hears', async () => {
  const said = (await transcript()).split('\n').filter(line => line.includes('"type":"user"')).map(line => (JSON.parse(line) as { message: { content: { text: string }[] } }).message.content[0]!.text);
  console.log('THE FERRET HEARS', JSON.stringify(said));
  expect(said.filter(text => text.includes('garden#50')).length).toBe(1);
});
