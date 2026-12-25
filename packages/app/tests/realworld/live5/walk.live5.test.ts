/**
 * LIVE-TEST AREA 5 (lynlee, throwaway, never merged): start a ferret, stop it, bring it back, its options, on a phone (390) and
 * once at 1280, on the real app + a real sandbox daemon (its own temp home), with the fake `claude` only (no login, no model).
 *
 * `FY_LIVE5=1` turns it on; `FY_LIVE5_OUT` is where `walk.json`, `walk.md` and the pictures go.
 * Every step records what a person SAW (screen text, the ferret's state said by the page AND by the daemon, the tmux session) and a
 * picture; a step that fails records WHY and the walk goes on. Nothing here is a pass/fail claim about the code.
 */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { screenText } from '../bad-network/phone.ts';
import { pageSettled } from '../../support/browser/index.ts';
import { fakeHarness, type FakeHarness } from '../bad-network/talk.ts';
import { type World, startWorld } from '../bad-network/world.ts';

setDefaultTimeout(25 * 60_000);
const enabled = process.env.FY_LIVE5 === '1';
const OUT = process.env.FY_LIVE5_OUT ?? '/tmp/fy-live5-out';
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

interface Step {
  readonly area: string;
  readonly step: string;
  readonly did: string;
  readonly saw: string;
  readonly daemon: string;
  readonly ok: boolean;
  readonly picture: string;
}
const steps: Step[] = [];
let world: World;
let harness: FakeHarness;
let shot = 0;

const log = (line: string): void => {
  const text = `${new Date().toISOString()} ${line}\n`;
  process.stderr.write(text);
  appendFileSync(join(OUT, 'run.log'), text);
};

/** What the daemon says of every ferret (id, name, state) and whether its private tmux has a session. */
const daemonSays = async (): Promise<string> => {
  const answer = await world.adminCall('GET', '/v1/ferrets');
  let rows = '';
  try {
    const parsed = JSON.parse(answer.text) as { ferrets?: { id: string; name?: string; state?: string }[] } | { id: string; name?: string; state?: string }[];
    const list = Array.isArray(parsed) ? parsed : (parsed.ferrets ?? []);
    rows = list.map(f => `${f.name ?? f.id}=${f.state ?? '?'}`).join(', ');
  } catch {
    rows = `unreadable (${answer.status})`;
  }
  const socket = `${world.daemon.home}/state/terminals/tmux.sock`;
  const tmux = Bun.spawnSync([harness.tmux, '-S', socket, 'list-sessions'], { stdout: 'pipe', stderr: 'pipe' });
  const sessions = tmux.stdout.toString().trim().split('\n').filter(Boolean).length;
  return `${rows || 'no ferrets'}; tmux sessions: ${tmux.exitCode === 0 ? sessions : 'none (no server)'}`;
};

/** One recorded step: the action runs, then the page text, the daemon's word and a picture are written down. */
const record = async (page: Page, area: string, step: string, did: string, action: () => Promise<void>): Promise<void> => {
  let ok = true;
  let why = '';
  try {
    await action();
  } catch (error) {
    ok = false;
    why = ` FAILED: ${String(error instanceof Error ? error.message : error).split('\n')[0]?.slice(0, 160)}`;
  }
  await sleep(700);
  shot += 1;
  const picture = `${String(shot).padStart(2, '0')}-${area}-${step}.png`;
  await page.screenshot({ path: join(OUT, picture) }).catch(() => undefined);
  const saw = `${await screenText(page, 520)}${why}`;
  const daemon = await daemonSays().catch(() => 'daemon unreadable');
  steps.push({ area, step, did, saw, daemon, ok, picture });
  log(`${ok ? 'ok  ' : 'FAIL'} ${area}/${step}: ${saw.slice(0, 110)} | daemon: ${daemon.slice(0, 80)}`);
};

const base = (): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;

/** The id of the ferret that is not the planted talking one (the one this walk started). */
let knownIds = new Set<string>();
const allIds = async (): Promise<string[]> => {
  const answer = await world.adminCall('GET', '/v1/ferrets');
  const parsed = JSON.parse(answer.text) as { ferrets?: { id: string }[] } | { id: string }[];
  return (Array.isArray(parsed) ? parsed : (parsed.ferrets ?? [])).map(f => f.id);
};
const newestFerret = async (): Promise<string | undefined> => (await allIds()).find(id => !knownIds.has(id));

const stateOf = async (id: string): Promise<string> =>
  (JSON.parse((await world.adminCall('GET', `/v1/ferrets/${id}`)).text) as { state?: string }).state ?? '?';

const waitState = async (id: string, wanted: string[], ms = 60_000): Promise<string> => {
  const end = Date.now() + ms;
  let state = '?';
  while (Date.now() < end) {
    state = await stateOf(id);
    if (wanted.includes(state)) return state;
    await sleep(400);
  }
  throw new Error(`the daemon never said ${wanted.join('/')}: last ${state}`);
};


/** Gives the planted runtime's profile one made-up layer (an empty profile blocks a runtime), then confirms what is held, as the owner would at the machine. */
const layerTheProfile = async (): Promise<string> => {
  const put = async (relative: string, text: string): Promise<void> => {
    const file = join(world.daemon.home, relative);
    await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
    await writeFile(file, text, { mode: 0o600 });
  };
  await put('config/instructions/plain-rule.yaml', 'text: Synthetic walk instructions, nothing real.\n');
  await put('config/model-sets/walk-models.yaml', 'models:\n  - claude-opus-5-5\ndefault: claude-opus-5-5\n');
  await put('config/profiles/plain.yaml', 'contents:\n  - modelSets/walk-models\n  - instructions/plain-rule\n');
  const confirmed: string[] = [];
  const end = Date.now() + 40_000;
  while (Date.now() < end) {
    await sleep(1500);
    const status = await world.adminCall('GET', '/v1/config/status');
    const pending = (JSON.parse(status.text) as { pending?: { path: string; etag: string }[] }).pending ?? [];
    for (const held of pending) {
      const ok = await world.adminCall('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
      confirmed.push(held.path + ':' + ok.status);
    }
    if (confirmed.length > 0 && pending.length === 0) break;
  }
  return confirmed.join(', ') || 'nothing was held';
};

let pathDepth = 0;
const inPath = async <T,>(work: () => Promise<T>): Promise<T> => {
  if (pathDepth > 0) return work();
  pathDepth += 1;
  try {
    return await harness.withPath(work);
  } finally {
    pathDepth -= 1;
  }
};

const walk = async (page: Page, width: 'phone' | 'laptop'): Promise<void> => {
  const tag = width === 'phone' ? 'p' : 'l';
  knownIds = new Set(await allIds());
  // 1. THE NEW-FERRET SCREEN
  await record(page, `${tag}1new`, 'open', 'opened New ferret', async () => {
    await page.goto(`${base()}/new`);
    await page.locator('[data-new-ferret-form]').waitFor({ timeout: 60_000 });
  });
  await record(page, `${tag}1new`, 'options', 'opened More options', async () => {
    await page.locator('[data-new-ferret-advanced] summary').click();
  });
  await record(page, `${tag}1new`, 'later', 'pressed Not now on the Name this machine card', async () => {
    await page.getByRole('button', { name: 'Not now' }).first().click({ timeout: 5000 });
  });
  await record(page, `${tag}1new`, 'runtime', 'looked at the Runtime field (opened "needs setup" if shown)', async () => {
    const fold = page.getByText(/needs? setup/u).first();
    if (await fold.isVisible().catch(() => false)) await fold.click({ timeout: 5000 });
    await page.waitForTimeout(500);
  });
  await record(page, `${tag}1new`, 'fill', 'typed a name, picked a folder, typed a first message', async () => {
    await page.locator('[data-new-ferret-advanced] input.kt-input').first().fill(width === 'phone' ? 'Walk Phone' : 'Walk Laptop');
    await page.locator('[data-where-browse]').first().click({ timeout: 10_000 });
    const recent = page.locator('[data-where-recent-folder]').first();
    await recent.waitFor({ timeout: 10_000 });
    await recent.click();
    await page.locator('#fy-new-ferret-mode').click({ timeout: 10_000 });
    const pick = page.getByRole('option', { name: /Interactive/u }).first();
    if (await pick.isVisible({ timeout: 3000 }).catch(() => false)) await pick.click();
    else await page.getByText('Interactive', { exact: true }).first().click({ timeout: 5000 });
    await page.locator('textarea').first().fill('Please say hello. (made-up walk, no model)');
  });
  // 2. START
  let id = '';
  await record(page, `${tag}2start`, 'press', 'pressed Start ferret', async () => {
    await inPath(async () => {
      await page.getByRole('button', { name: 'Start ferret' }).click();
      const end = Date.now() + 60_000;
      while (Date.now() < end && (await newestFerret()) === undefined) await sleep(400);
      id = (await newestFerret()) ?? '';
      if (id === '') throw new Error('no new ferret appeared in the daemon in 60 s');
      await waitState(id, ['working', 'idle', 'waiting', 'needs-you']);
    });
  });
  if (id === '') return;
  await record(page, `${tag}2start`, 'page', 'looked at where the page went after Start', async () => {
    await page.waitForURL(url => url.pathname.includes(id) || url.pathname.includes('/ferrets'), { timeout: 20_000 });
  });
  // 3. THE FERRET'S OPTIONS (the header menu)
  await page.goto(`${base()}/ferrets/${id}/chat`).catch(() => undefined);
  await record(page, `${tag}3opts`, 'header', 'opened the ferret page', async () => {
    await page.locator('[data-ferret-state]').first().waitFor({ timeout: 60_000 });
  });
  const menu = page.getByRole('button', { name: /^Options$/u }).first();
  await record(page, `${tag}3opts`, 'menu', 'opened the actions menu', async () => {
    await menu.click({ timeout: 15_000 });
  });
  await record(page, `${tag}3opts`, 'rename', 'opened Rename…', async () => {
    await page.getByText('Rename…').first().click({ timeout: 10_000 });
  });
  await page.keyboard.press('Escape').catch(() => undefined);
  // 4. STOP
  await record(page, `${tag}4stop`, 'ask', 'chose Stop ferret…', async () => {
    if (!(await page.getByText('Stop ferret…').first().isVisible().catch(() => false))) await menu.click({ timeout: 15_000 });
    await page.getByText('Stop ferret…').first().click({ timeout: 10_000 });
  });
  await record(page, `${tag}4stop`, 'confirm', 'confirmed Stop ferret', async () => {
    await page.getByRole('button', { name: 'Stop ferret', exact: true }).click({ timeout: 10_000 });
    await waitState(id, ['stopped', 'ended']);
  });
  // 5. BRING IT BACK
  await record(page, `${tag}5back`, 'resume', 'pressed Resume', async () => {
    await inPath(async () => {
      const resume = page.getByRole('button', { name: 'Resume', exact: true }).first();
      await resume.waitFor({ timeout: 20_000 });
      await resume.click();
      await waitState(id, ['working', 'idle', 'waiting', 'needs-you']);
    });
  });
  await record(page, `${tag}5back`, 'restart', 'chose Restart CLI and confirmed', async () => {
    await menu.click({ timeout: 15_000 });
    await page.getByText('Restart CLI').first().click({ timeout: 10_000 });
    await inPath(async () => {
      await page.getByRole('button', { name: 'Restart', exact: true }).click({ timeout: 10_000 });
      await sleep(3_000);
      const anyway = page.getByRole('button', { name: 'Restart anyway' });
      if (await anyway.isVisible({ timeout: 4000 }).catch(() => false)) {
        await page.screenshot({ path: join(OUT, tag + '5back-paused.png') }).catch(() => undefined);
        await anyway.click({ timeout: 10_000 });
        await sleep(4_000);
      }
      await waitState(id, ['working', 'idle', 'waiting', 'needs-you']);
    });
  });
  // 6. THE LIST (what a person finds again)
  await record(page, `${tag}6list`, 'list', 'opened the ferrets list', async () => {
    await page.goto(`${base()}/ferrets`);
    await page.waitForTimeout(1500);
  });
  // 7. STOP AGAIN at the end so nothing is left running
  await record(page, `${tag}7end`, 'stopagain', 'stopped it again by the API (clean-up, not a person act)', async () => {
    await world.adminCall('POST', `/v1/ferrets/${id}/stop`, {});
    await waitState(id, ['stopped', 'ended']).catch(() => undefined);
  });
};


const nap = (ms: number) => new Promise(done => setTimeout(done, ms));
/** Pairs the phone the way a person does: open the link, press Connect, wait to leave /pair (no toast wait). */
const ownPair = async (w: World, tag: string) => {
  const target = await w.pairTarget();
  const { context, page } = await w.phone();
  try {
    await page.goto(target.url);
    await page.evaluate(f => { window.location.hash = f; }, target.fragment);
    await pageSettled(page);
    await page.getByRole('button', { name: 'Connect' }).click();
    for (let i = 0; i < 120 && new URL(page.url()).pathname.startsWith('/pair'); i += 1) await nap(500);
    await nap(3000);
    await page.getByRole('button', { name: 'Not now' }).first().click({ timeout: 4000 }).catch(() => undefined);
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 240_000, polling: 500 });
  } catch (error) {
    await page.screenshot({ path: join(OUT, tag + '-pairfail.png') }).catch(() => undefined);
    const words = await page.evaluate(() => document.body.innerText.slice(0, 600)).catch(() => '?');
    writeFileSync(join(OUT, tag + '-pairfail.txt'), String(error).split(target.code).join('[code]').slice(0, 600) + '\n' + new URL(page.url()).pathname.replace(/\/d\/[^/]+/, '/d/X') + '\n' + words.split(target.code).join('[code]'));
    throw new Error('pairing failed: ' + String(error).split('\n')[0].split(target.code).join('[code]'));
  }
  return { context, page };
};

describe.skipIf(!enabled)('live test area 5: start, stop, bring back, options', () => {
  beforeAll(async () => {
    mkdirSync(OUT, { recursive: true });
    process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
    world = await startWorld({ seed: 20261225, board: false, talk: true });
    harness = await fakeHarness();
    appendFileSync(join(OUT, 'run.log'), 'layer the profile: ' + (await layerTheProfile()) + '\n');
  }, 600_000);
  afterAll(async () => {
    writeFileSync(join(OUT, 'walk.json'), JSON.stringify(steps, null, 2));
    const md = steps
      .map(s => `### ${s.area} / ${s.step} ${s.ok ? '' : '(FAILED)'}\n- did: ${s.did}\n- saw: ${s.saw}\n- daemon: ${s.daemon}\n- picture: ${s.picture}\n`)
      .join('\n');
    writeFileSync(join(OUT, 'walk.md'), md);
    await harness?.remove().catch(() => undefined);
    await world?.stop();
  });

  test('on a phone (390 wide), then once at 1280', async () => {
    await inPath(async () => {
      const { page } = await ownPair(world, 'phone');
      await walk(page, 'phone');
      const paired = await ownPair(world, 'laptop');
      await paired.page.setViewportSize({ width: 1280, height: 900 });
      await walk(paired.page, 'laptop');
    });
  });
});
