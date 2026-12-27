/**
 * THE SIX EVERYDAY JOBS ON VERSION 4 (a walk for the agenda comparison; made-up words only, test server only).
 * Modelled on `bench-app-load.ts`: a compiled `fyd`, the real rendezvous, the built PWA in a real Chrome, pairing through the
 * confirm screen. Step 1 (`--discover`): boot, seed three ferrets, raise items, take pictures and dump what the page holds.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { withE2eEnvironment } from '../../tests/e2e/fixture.ts';
import { seedRunningSession } from '../../tests/e2e/support/seeded-session.ts';
import {
  buildPwaBundle,
  clickFirstPresent,
  harnessTeardown,
  launchChrome,
  startDirectSinkhole,
  startPwaOrigin,
  startRelayDirectory,
  startRendezvous,
  waitForDaemonFingerprint,
} from '../../tests/e2e/support/relay-harness.ts';

const REPOSITORY_ROOT = resolve(import.meta.dir, '../..');
const PAIRING_LINK = /https?:\/\/\S*#v\d;\S+/u;
const OUT = process.env.SIX_OUT ?? '/tmp/six-jobs-v4';

const binary = (prefix: 'fy' | 'fyd'): string => join(REPOSITORY_ROOT, 'dist', 'bin', `${prefix}-linux-x64-baseline`);
const log = (line: string): void => console.error(`[six-jobs ${new Date().toISOString().slice(11, 19)}] ${line}`);

const FERRETS = [
  { id: 'fy_s_sixjobsgarden00000001', name: 'Garden planner' },
  { id: 'fy_s_sixjobspicnic00000002', name: 'Picnic helper' },
  { id: 'fy_s_sixjobsbudget00000003', name: 'Budget keeper' },
];

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });
  process.env.CLI_BIN ??= binary('fy');
  const teardown = harnessTeardown();
  await withE2eEnvironment(async env => {
    const rendezvous = await startRendezvous(env.paths.root, teardown, []);
    const directory = await startRelayDirectory();
    directory.publish(rendezvous.relayUrl);
    const sinkhole = await startDirectSinkhole(teardown);
    const served = await startPwaOrigin(await buildPwaBundle(directory.origin), teardown);
    const appOrigin = served.origin.replace('//127.0.0.1:', '//localhost:');

    for (const [index, ferret] of FERRETS.entries())
      await seedRunningSession(env.paths.fyHome, new Date(Date.now() - index * 60_000).toISOString(), {
        sessionId: ferret.id,
        name: ferret.name,
        turnState: 'your-turn',
        journal: 20,
      });
    const configPath = join(env.paths.root, 'daemon.json');
    await writeFile(
      configPath,
      `${JSON.stringify({ publicUrl: sinkhole.origin, corsOrigins: [appOrigin], carriers: [{ kind: 'bind', host: '127.0.0.1', port: env.ports.api }] }, null, 2)}\n`,
    );
    const boot = async (): Promise<void> =>
      await env.startDaemon({
        command: [binary('fyd'), '--config', configPath],
        readyUrl: env.httpUrl('/v1/health'),
        timeoutMs: 30_000,
        env: { FY_RELAY_DIRECTORY_ORIGIN: directory.origin },
      });
    const before = await rendezvous.dialled();
    await boot();
    const fingerprint = await waitForDaemonFingerprint(rendezvous, before);
    await env.stopDaemon();
    await rendezvous.allow(fingerprint);
    await boot();
    for (let waited = 0; waited < 200; waited += 1) {
      const rows = await rendezvous.sockets().catch(() => []);
      if (rows.some(row => row.rendezvous.includes(fingerprint) && row.roles.includes('daemon'))) break;
      await Bun.sleep(100);
    }
    const minted = await env.runFy(['pair', '--no-wait'], { FY_URL: env.httpUrl() });
    const link = PAIRING_LINK.exec(`${minted.out}\n${minted.err}`)?.[0];
    if (link === undefined) throw new Error(`no pairing link: ${minted.err}`);
    const pairUrl = `${appOrigin}/pair#${link.slice(link.indexOf('#') + 1)}`;
    log('daemon up, link minted');

    const token = (await Bun.file(join(env.paths.fyHome, 'api-token')).text()).trim();
    const connection = { FY_URL: env.httpUrl(), FY_TOKEN: token };
    const attention = async (ferret: string, args: string[]): Promise<void> => {
      const done = await env.runFy(['attention', 'add', ...args], { ...connection, FY_SESSION_ID: ferret });
      log(
        `attention add ${args[0]} -> ${done.code} ${done.out.trim().slice(0, 600)} ERR: ${done.err.trim().slice(-600)}`,
      );
    };
    const [garden, picnic, budget] = FERRETS.map(f => f.id) as [string, string, string];
    const common = (): string[] => [
      '--premise',
      'The family trip is almost planned.',
      '--context',
      'Nothing else waits on it.',
    ];
    await attention(garden, [
      'Where the holiday photos live',
      '--title',
      'Where the holiday photos live',
      '--kind',
      'choice',
      '--option',
      'Home',
      '--option',
      'Cloud',
      '--option',
      'Both',
      '--recommend',
      'Home',
      ...common(),
    ]);
    await attention(garden, [
      'Details for the garden party',
      '--title',
      'Details for the garden party',
      '--kind',
      'form',
      '--field',
      'day|one|Which day|Saturday|Sunday',
      '--field',
      'guests|text|How many guests',
      '--field',
      'food|text|What food',
      '--field',
      'rain|yesno|Move indoors if it rains',
      ...common(),
    ]);
    await attention(picnic, [
      'Which day for the picnic',
      '--title',
      'Which day for the picnic',
      '--kind',
      'choice',
      '--option',
      'Saturday',
      '--option',
      'Sunday',
      ...common(),
    ]);
    await attention(picnic, [
      'Who brings the lemonade',
      '--title',
      'Who brings the lemonade',
      '--kind',
      'choice',
      '--option',
      'Mia',
      '--option',
      'Ravi',
      '--option',
      'Noor',
      ...common(),
    ]);
    await attention(picnic, [
      'Colour for the garden door',
      '--title',
      'Colour for the garden door',
      '--kind',
      'choice',
      '--option',
      'Green',
      '--option',
      'Blue',
      ...common(),
    ]);
    await attention(budget, [
      'Name for the big tent',
      '--title',
      'Name for the big tent',
      '--kind',
      'choice',
      '--option',
      'Red',
      '--option',
      'Yellow',
      ...common(),
    ]);
    await attention(budget, [
      'Keep the old fridge',
      '--title',
      'Keep the old fridge',
      '--kind',
      'choice',
      '--option',
      'Keep',
      '--option',
      'Replace',
      ...common(),
    ]);

    const browser = await launchChrome(teardown);
    const page = browser.page as unknown as {
      goto(url: string, o?: object): Promise<unknown>;
      waitForSelector(s: string, o?: object): Promise<unknown>;
      setViewportSize(v: { width: number; height: number }): Promise<void>;
      screenshot(o: { path: string }): Promise<unknown>;
      evaluate<T>(f: string): Promise<T>;
      emulateMedia(o: { colorScheme: 'dark' | 'light' }): Promise<void>;
      goBack(): Promise<unknown>;
      url(): string;
    };
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('about:blank');
    await page.goto(pairUrl, { waitUntil: 'networkidle', timeout: 30_000 });
    await page.waitForSelector('[data-pairing-stage="confirm"]', { timeout: 20_000 });
    if ((await clickFirstPresent(browser.page, ['[data-pair-confirm]'])) === null)
      throw new Error('no confirm control');
    await Promise.race([
      page.waitForSelector('[data-pairing-stage="paired"]', { timeout: 45_000 }),
      page.waitForSelector('[data-pairing-stage]', { state: 'detached', timeout: 45_000 }),
    ]);
    log('paired');
    const dump = async (label: string, url: string, width: number, height: number): Promise<void> => {
      await page.setViewportSize({ width, height });
      await page.goto(url, { waitUntil: 'networkidle', timeout: 45_000 });
      await Bun.sleep(3_000);
      await page.evaluate(`document.querySelector('[aria-label="Cancel the passkey confirmation"]')?.click()`);
      await Bun.sleep(500);
      await page.screenshot({ path: join(OUT, `${label}-${String(width)}.png`) });
      const text = await page.evaluate<string>('document.body.innerText');
      const controls = await page.evaluate<string>(
        `JSON.stringify([...document.querySelectorAll('button,a,[role=tab],input,textarea,[data-testid]')].slice(0,120).map(e=>({t:e.tagName,txt:(e.innerText||e.value||e.getAttribute('aria-label')||'').slice(0,50),a:[...e.attributes].filter(x=>x.name.startsWith('data-')||x.name==='href'||x.name==='role').map(x=>x.name+'='+x.value.slice(0,40)).join(' ')})))`,
      );
      await writeFile(join(OUT, `${label}-${String(width)}.txt`), `URL ${page.url()}\n\n${text}\n\n${controls}\n`);
      log(`dumped ${label} ${String(width)}`);
    };
    const base = `${appOrigin}/d/${fingerprint}`;
    for (const width of [390, 1280]) {
      const height = width === 390 ? 844 : 900;
      await dump('list', base, width, height);
      await dump('chat-garden', `${base}/session/${garden}`, width, height);
      await dump('agenda', `${base}/agenda`, width, height);
    }
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(base, { waitUntil: 'networkidle', timeout: 45_000 });
      await Bun.sleep(2_000);
      await page.evaluate(`document.querySelector('[aria-label="Cancel the passkey confirmation"]')?.click()`);
      await page.evaluate(`document.querySelector('[data-app-tab=attention]')?.click()`);
      await Bun.sleep(3_000);
      await page.screenshot({ path: join(OUT, `inbox-${String(width)}.png`) });
      const controls = await page.evaluate<string>(
        `JSON.stringify([...document.querySelectorAll('a,button,[role=tab],input,textarea')].slice(0,160).map(e=>({t:e.tagName,txt:(e.innerText||e.value||e.getAttribute('aria-label')||'').slice(0,60),a:[...e.attributes].filter(x=>x.name.startsWith('data-')||x.name==='href').map(x=>x.name+'='+x.value.slice(0,70)).join(' ')})))`,
      );
      await writeFile(
        join(OUT, `inbox-${String(width)}.txt`),
        `URL ${page.url()}\n${await page.evaluate<string>('document.body.innerText')}\n\n${controls}`,
      );
    }
    const snap = async (label: string, width: number): Promise<void> => {
      await Bun.sleep(1_500);
      await page.screenshot({ path: join(OUT, `${label}-${String(width)}.png`) });
      const controls = await page.evaluate<string>(
        `JSON.stringify([...document.querySelectorAll('a,button,[role=tab],input,textarea,select')].slice(0,200).map(e=>({t:e.tagName,txt:(e.innerText||e.value||e.getAttribute('aria-label')||'').slice(0,60),a:[...e.attributes].filter(x=>x.name.startsWith('data-')||x.name==='href'||x.name==='type').map(x=>x.name+'='+x.value.slice(0,70)).join(' ')})))`,
      );
      await writeFile(
        join(OUT, `${label}-${String(width)}.txt`),
        `URL ${page.url()}\n${await page.evaluate<string>('document.body.innerText')}\n\n${controls}`,
      );
    };
    const clickText = async (text: string): Promise<void> => {
      await page.evaluate(
        `[...document.querySelectorAll('a,button,[role=button],[role=tab]')].find(e=>(e.innerText||'').includes(${JSON.stringify(text)}))?.click()`,
      );
    };
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(base, { waitUntil: 'networkidle', timeout: 45_000 });
      await Bun.sleep(2_000);
      await page.evaluate(`document.querySelector('[aria-label="Cancel the passkey confirmation"]')?.click()`);
      await clickText('Inbox');
      await Bun.sleep(2_500);
      await snap('inbox2', width);
      await clickText('Where the holiday photos live');
      await snap('item-choice', width);
      await page.goBack();
      await Bun.sleep(1_500);
      await clickText('Answer quickly');
      await snap('quick', width);
    }
    log(`discovery2 done`);
    log(`done; files in ${OUT}`);
    process.exit(0);
  });
}

await main();
