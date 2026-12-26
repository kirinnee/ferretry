/**
 * A LOGIN ADDED ELSEWHERE SHOWS AT ONCE, in a real browser over the real daemon, with no reload and no timer.
 *
 * The page is open on New ferret, then Settings > Runtimes, then Settings > Logins. Each time a login is added the way `fy`
 * adds one (stage, then apply: no runtime file is written), and the row must appear on the page that was open. The browser's
 * own requests are counted from the daemon's meter (what a carried caller asked): a few reads, never a storm.
 *
 * The logins are environment logins with a made-up gateway address: no token, no sign-in, no ferret is started. (An empty
 * signed-out slot makes no runtime, so it would show nowhere.)
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
let world: World;
let page: Page;

beforeAll(async () => {
  world = await startWorld({ seed: 12, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as {
    etag: string;
  };
  await world.adminCall('PUT', '/v1/config/file', {
    path: 'host.yaml',
    text: 'name: Garden computer\n',
    etag: hostFile.etag,
  });
  const target = await world.pairTarget();
  ({ page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  // Paired: the app leaves the pair page (for the machine's setup, or after a passkey offer a person declines).
  const offer = page.locator('[data-first-passkey-offer]');
  await page
    .waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 })
    .catch(async () => {
      if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click();
      await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
    });
});

afterAll(async () => {
  await world?.stop();
});

const at = (path: string) => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`;

/** Adds an empty login the way `fy login add` does: a staged change, then its apply. */
const addLogin = async (id: string): Promise<void> => {
  const staged = await world.adminCall('POST', '/v1/logins/changes', {
    kind: 'login.add',
    id,
    harness: 'claude-code',
    store: 'environment',
    env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test' },
  });
  if (staged.status !== 200) throw new Error(`staging ${id} answered ${staged.status}: ${staged.text.slice(0, 300)}`);
  const changeId = (JSON.parse(staged.text) as { id: string }).id;
  const applied = await world.adminCall('POST', `/v1/logins/changes/${changeId}/apply`, {});
  if (applied.status !== 200)
    throw new Error(`applying ${id} answered ${applied.status}: ${applied.text.slice(0, 300)}`);
};

/** Adds a runtime of that login the way `fy runtime add` does (a login alone makes none): a staged change, then its apply. */
const addRuntime = async (loginId: string, name: string): Promise<void> => {
  const profiles = JSON.parse((await world.adminCall('GET', '/v1/runtimes/profiles')).text) as {
    profiles?: { name: string; harness?: string }[];
  };
  const profile = profiles.profiles?.find(item => item.harness === 'claude-code')?.name ?? profiles.profiles?.[0]?.name;
  if (profile === undefined) throw new Error('the machine has no profile to put a runtime on');
  const staged = await world.adminCall('POST', '/v1/runtimes/proposals', {
    change: {
      kind: 'runtime.put',
      name,
      credential: loginId,
      harness: 'claude-code',
      profile,
      create: true,
      namedByOwner: true,
    },
  });
  if (staged.status !== 200) throw new Error(`staging ${name} answered ${staged.status}: ${staged.text.slice(0, 300)}`);
  const changeId = (JSON.parse(staged.text) as { id: string }).id;
  const applied = await world.adminCall('POST', `/v1/runtimes/proposals/${changeId}/apply`, {});
  if (applied.status !== 200)
    throw new Error(`applying ${name} answered ${applied.status}: ${applied.text.slice(0, 300)}`);
};

/** What the daemon was asked to read since the reset, by a carried caller (the page). */
const reads = (): { runtimes: number; logins: number } => {
  const routes = world.routeEntries().map(entry => entry.route);
  return {
    runtimes: routes.filter(route => route === 'GET /v1/runtimes').length,
    logins: routes.filter(route => route === 'GET /v1/logins').length,
  };
};

const phases: readonly { name: string; path: string; row: ((id: string) => string) | undefined }[] = [
  // This world has no tool a runtime can launch with, and the page offers a runtime only where it can launch: so what is proved on
  // this page is that it HEARD (it read the runtimes again with no reload); the tile itself is the screens' branch, with a tool.
  { name: 'New ferret', path: '/new', row: undefined },
  { name: 'Settings > Runtimes', path: '/settings/runtimes/runtimes', row: id => `[data-runtime-card="${id}"]` },
  { name: 'Settings > Logins', path: '/settings/logins/logins', row: id => `[data-login-row="${id}"]` },
];

for (const [index, phase] of phases.entries()) {
  test(`${phase.name}: a login added with fy shows with the page open, no reload`, async () => {
    const id = `live-${String.fromCharCode(97 + index)}`;
    await page.goto(at(phase.path));
    await page.waitForLoadState('load');
    // The page reads what it shows once, then is still: give that read the time it takes, then count from here.
    await page.waitForTimeout(6_000);
    await page.evaluate(() => {
      (window as unknown as { __stay: number }).__stay = 1;
    });
    world.resetCounters();

    await addLogin(id);
    // A login on its own makes no runtime: the two runtime pages are shown a runtime added on it.
    if (phase.name !== 'Settings > Logins') await addRuntime(id, id);

    const wanted = phase.row;
    if (wanted === undefined) {
      const until = Date.now() + 20_000;
      while (reads().runtimes === 0 && Date.now() < until) await page.waitForTimeout(250);
      expect(reads().runtimes).toBeGreaterThan(0);
    }
    await (wanted === undefined ? Promise.resolve() : page.waitForSelector(wanted(id), { timeout: 20_000 })).catch(
      async (error: unknown) => {
        const held = await page.evaluate(() => ({
          url: location.pathname,
          tiles: [...document.querySelectorAll('[data-runtime-tile]')].map(node =>
            node.getAttribute('data-runtime-tile'),
          ),
          cards: [...document.querySelectorAll('[data-runtime-card]')].map(node =>
            node.getAttribute('data-runtime-card'),
          ),
          text: document.body.innerText.slice(0, 400),
        }));
        const daemon = JSON.parse((await world.adminCall('GET', '/v1/runtimes')).text) as {
          runtimes?: { name: string; launch: unknown }[];
        };
        const login = JSON.parse((await world.adminCall('GET', '/v1/logins')).text) as {
          logins?: { id: string; status?: { word: string } }[];
        };
        console.log(
          `DAEMON says runtimes ${JSON.stringify((daemon.runtimes ?? []).map(row => [row.name, row.launch]))} logins ${JSON.stringify((login.logins ?? []).map(row => [row.id, row.status?.word]))}`,
        );
        throw new Error(
          `${id} did not show on ${phase.name}: ${JSON.stringify(held)} (${String(error).split('\n')[0]})`,
        );
      },
    );
    expect(await page.evaluate(() => (window as unknown as { __stay?: number }).__stay)).toBe(1);
    const seen = reads();
    console.log(
      `${phase.name}: ${id} shown; the page read /v1/runtimes ${seen.runtimes} time(s), /v1/logins ${seen.logins}`,
    );
    // A few reads for a change, never a storm.
    expect(seen.runtimes + seen.logins).toBeGreaterThan(0);
    expect(seen.runtimes).toBeLessThanOrEqual(4);
    expect(seen.logins).toBeLessThanOrEqual(6);
  });
}

/** A change to a login that is ALREADY listed, the way `fy login` makes one: staged, then applied. */
const changeLogin = async (change: Record<string, unknown>): Promise<void> => {
  const staged = await world.adminCall('POST', '/v1/logins/changes', change);
  if (staged.status !== 200)
    throw new Error(`staging ${String(change.kind)} answered ${staged.status}: ${staged.text.slice(0, 300)}`);
  const changeId = (JSON.parse(staged.text) as { id: string }).id;
  const applied = await world.adminCall('POST', `/v1/logins/changes/${changeId}/apply`, {});
  if (applied.status !== 200)
    throw new Error(`applying ${String(change.kind)} answered ${applied.status}: ${applied.text.slice(0, 300)}`);
};

// A login that is ALREADY listed (with its runtime) changes elsewhere, signed out and then signed in again: the pages that were open
// read again with no reload and no timer, a few reads and never a storm. This world has no tool a runtime can launch with, so what is
// proved is that each page HEARD it and the runtime's card stayed; the tile itself is proved by the unit rows of each screen.
for (const [index, phase] of [phases[0], phases[1]].entries()) {
  if (phase === undefined) continue;
  test(`${phase.name}: a listed login signed out and in again elsewhere is heard, no reload`, async () => {
    const id = `again-${String.fromCharCode(97 + index)}`;
    await addLogin(id);
    await addRuntime(id, id);
    await page.goto(at(phase.path));
    await page.waitForLoadState('load');
    await page.waitForTimeout(6_000);
    await page.evaluate(() => {
      (window as unknown as { __stay: number }).__stay = 1;
    });
    world.resetCounters();

    await changeLogin({ kind: 'login.signout', id }).catch(() => undefined);
    await changeLogin({
      kind: 'login.env',
      id,
      env: { ANTHROPIC_BASE_URL: 'https://another-gateway.example.test' },
    });

    const until = Date.now() + 20_000;
    while (reads().runtimes === 0 && Date.now() < until) await page.waitForTimeout(250);
    const seen = reads();
    console.log(
      `${phase.name}: ${id} changed; the page read /v1/runtimes ${seen.runtimes} time(s), /v1/logins ${seen.logins}`,
    );
    expect(seen.runtimes).toBeGreaterThan(0);
    expect(seen.runtimes).toBeLessThanOrEqual(6);
    expect(seen.logins).toBeLessThanOrEqual(8);
    expect(await page.evaluate(() => (window as unknown as { __stay?: number }).__stay)).toBe(1);
    if (phase.row !== undefined) expect(await page.locator(phase.row(id)).count()).toBeGreaterThan(0);
  });
}
