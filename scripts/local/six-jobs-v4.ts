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

    const transcripts = join(env.paths.root, 'transcripts');
    await mkdir(transcripts, { recursive: true });
    const transcriptOf = async (index: number): Promise<{ file: string; harnessSessionId: string }> => {
      const harnessSessionId = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
      const file = join(transcripts, `${harnessSessionId}.jsonl`);
      const at = Date.parse('2026-12-20T10:00:00.000Z');
      const rows = [
        {
          type: 'user',
          uuid: `u-${String(index)}`,
          timestamp: new Date(at).toISOString(),
          message: { role: 'user', content: 'Please plan the family trip with me.' },
        },
        {
          type: 'assistant',
          uuid: `a-${String(index)}`,
          timestamp: new Date(at + 1_000).toISOString(),
          message: {
            id: `m-${String(index)}`,
            role: 'assistant',
            model: 'claude-synthetic',
            stop_reason: 'end_turn',
            usage: { input_tokens: 100, output_tokens: 40 },
            content: [{ type: 'text', text: 'Done. A few things need your say, so I raised them for you.' }],
          },
        },
      ];
      await writeFile(file, `${rows.map(row => JSON.stringify({ ...row, sessionId: harnessSessionId })).join('\n')}\n`);
      return { file, harnessSessionId };
    };
    for (const [index, ferret] of FERRETS.entries())
      await seedRunningSession(env.paths.fyHome, new Date(Date.now() - index * 60_000).toISOString(), {
        sessionId: ferret.id,
        name: ferret.name,
        turnState: 'your-turn',
        journal: 20,
        transcript: await transcriptOf(index),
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
    const attention = async (ferret: string, args: string[]): Promise<string> => {
      const done = await env.runFy(['attention', 'add', ...args], { ...connection, FY_SESSION_ID: ferret });
      log(
        `attention add ${args[0]} -> ${done.code} ${done.out.trim().slice(0, 600)} ERR: ${done.err.trim().slice(0, 300).replace(/\n/gu, ' / ')}`,
      );
      return `${String(done.code)} ${done.out.trim().slice(0, 300)} ${done.err.trim().slice(0, 900)}`;
    };
    const fy = async (args: string[], ferret?: string): Promise<string> => {
      const done = await env.runFy(args, ferret === undefined ? connection : { ...connection, FY_SESSION_ID: ferret });
      return `${String(done.code)} ${done.out.trim().slice(0, 1500)} ${done.err.trim().slice(0, 800)}`;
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
    // A real passkey ceremony with Chrome's own virtual authenticator: the unlock a governed device needs before it may send.
    const session = await (
      browser.page as unknown as {
        context(): { newCDPSession(p: unknown): Promise<{ send(m: string, a?: object): Promise<unknown> }> };
      }
    )
      .context()
      .newCDPSession(browser.page);
    await session.send('WebAuthn.enable', { enableUI: false });
    await session.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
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
    await page.goto(`${appOrigin}/d/${fingerprint}`, { waitUntil: 'networkidle', timeout: 45_000 });
    await Bun.sleep(3_000);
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
    // A small remote control: a script dropped at /tmp/six-cmd/in.js runs with the page and helpers; its result lands in out.txt.
    const control = '/tmp/six-cmd';
    await mkdir(control, { recursive: true });
    const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
      ...names: string[]
    ) => (...args: unknown[]) => Promise<unknown>;
    const noPasskey = async (): Promise<void> => {
      await page.evaluate(`document.querySelector('[aria-label="Cancel the passkey confirmation"]')?.click()`);
    };
    log('control loop ready');
    for (;;) {
      if (await Bun.file(join(control, 'quit')).exists()) break;
      const code = Bun.file(join(control, 'in.js'));
      if (await code.exists()) {
        const text = await code.text();
        await Bun.write(join(control, 'in.js.done'), text);
        await Bun.file(join(control, 'in.js')).delete();
        let result: string;
        try {
          const run = new AsyncFunction(
            'page',
            'snap',
            'clickText',
            'sleep',
            'OUT',
            'log',
            'noPasskey',
            'attention',
            'ids',
            'fy',
            text,
          );
          result = String(
            await run(page, snap, clickText, Bun.sleep, OUT, log, noPasskey, attention, { garden, picnic, budget }, fy),
          );
        } catch (error) {
          result = `ERROR ${String(error)}`;
        }
        await Bun.write(join(control, 'out.txt'), result);
        await Bun.write(join(control, 'out.ready'), String(Date.now()));
      }
      await Bun.sleep(300);
    }
    log(`discovery2 done`);
    log(`done; files in ${OUT}`);
    process.exit(0);
  });
}

await main();
