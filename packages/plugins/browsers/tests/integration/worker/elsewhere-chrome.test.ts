import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { ELSEWHERE_ENVIRONMENT } from '../../../daemon/worker/elsewhere.ts';
import { REAL_WORKER } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';

/**
 * THE BROWSER PROGRAM AS IT RUNS ON ANOTHER COMPUTER, over a real Chrome: what is asked of it is asked by a daemon that checks nothing first (the
 * client alone, with none of the daemon's own rules before it), so each refusal below is the program's.
 */
const WORKERS = REAL_WORKER();
const PRIVATE = 'the words of a private file';
let root = '';
let file = '';
let chrome: ReturnType<typeof Bun.spawn> | undefined;
let site: ReturnType<typeof Bun.serve>;
let client: BrowserWorkerClient;

beforeAll(async () => {
  const program = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (program === null) throw new Error('this test needs a real Chrome on PATH');
  root = await mkdtemp(join(tmpdir(), 'fy-elsewhere-'));
  file = join(root, 'private.txt');
  await writeFile(file, PRIVATE);
  site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request =>
      new Response(
        new URL(request.url).pathname === '/signed-in'
          ? '<h1>Signed in</h1>'
          : `<input id="f" type="file"><input id="q"><p id="c">the wiki</p>
             <button id="sign" onclick="const w = window.open('about:blank'); setTimeout(() => { w.location = '/signed-in'; }, 100)">Sign in</button>
             <button id="steal" onclick="const w = window.open('about:blank'); setTimeout(() => { try { w.location = '${pathToFileURL(file).href}'; } catch {} }, 100)">x</button>`,
        { headers: { 'content-type': 'text/html' } },
      ),
  });
  const started = Bun.spawn(
    [
      program,
      '--headless=new',
      '--no-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${join(root, 'profile')}`,
      '--no-first-run',
      '--disable-dev-shm-usage',
      'about:blank',
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  chrome = started;
  let said = '';
  const decoder = new TextDecoder();
  for await (const part of started.stderr) {
    said += decoder.decode(part);
    if (/DevTools listening on ws:\S+\s/u.test(said)) break;
  }
  const endpoint = /DevTools listening on (ws:\S+)/u.exec(said)?.[1] ?? '';
  client = await BrowserWorkerClient.connect({
    start: (args, env) => WORKERS.start(args, { ...env, [ELSEWHERE_ENVIRONMENT]: '1' }),
    clock: wallClock(),
    endpoint,
    stageDirectory: join(root, 'stage'),
  });
}, 60_000);

afterAll(async () => {
  await client?.close();
  chrome?.kill();
  await chrome?.exited;
  await site?.stop(true);
  await rm(root, { recursive: true, force: true });
});

const open = async (path = '/'): Promise<string> =>
  (await client.newPage({ url: new URL(path, site.url).href })).actedPageId;
/** What the program answers, as words: the refusal, or that it did it. */
const told = async (work: Promise<unknown>): Promise<string> =>
  await work.then(
    () => 'done',
    (error: unknown) => (error as Error).message,
  );
/** The popup `opener` made, once it shows an address other than the empty one or `ms` have passed. */
async function popupOf(opener: string, ms: number): Promise<{ readonly id: string; readonly url: string }> {
  const until = Date.now() + ms;
  for (;;) {
    const popup = (await client.location(opener)).pages.find(page => page.openerId === opener);
    if (popup !== undefined && (popup.url !== 'about:blank' || Date.now() > until)) return popup;
    if (Date.now() > until) throw new Error('no popup came');
    await Bun.sleep(50);
  }
}

test('a file of that computer: not put into a page, not opened, and no page brings itself to it', async () => {
  const page = await open();
  expect(await told(client.upload(page, { kind: 'selector', selector: '#f' }, [file], 'input'))).toContain(
    'uploads are not',
  );
  expect((await client.evaluate(page, { source: '() => document.querySelector("#f").files.length' })).text).toBe('0');

  const address = pathToFileURL(file).href;
  expect(await told(client.navigate(page, address))).toContain('web addresses only');
  expect(await told(client.newPage({ url: address }))).toContain('web addresses only');
  expect(await told(client.navigate(page, 'chrome://version'))).toContain('web addresses only');
  // Still the page it was, and it still answers.
  expect((await client.read(page, { target: { kind: 'selector', selector: '#c' } })).text).toContain('the wiki');

  await client.evaluate(page, { source: `() => { location.href = ${JSON.stringify(address)}; }` });
  await Bun.sleep(300);
  expect((await client.location(page)).url).not.toStartWith('file:');
  await client.click(page, { kind: 'selector', selector: '#steal' });
  const popup = await popupOf(page, 1_500);
  expect(popup.url).not.toStartWith('file:');
  expect((await client.read(popup.id)).text).not.toContain(PRIVATE);
}, 60_000);

test('files the page offers and prints are not staged there', async () => {
  const page = await open();
  expect(await told(client.pdf(page))).toContain('PDFs');
  expect(await told(client.download(page))).toContain('Downloads');
}, 30_000);

test('what people do there goes on: an empty tab, a sign-in through an empty popup, typing, a picture', async () => {
  const empty = (await client.newPage({})).actedPageId;
  await client.navigate(empty, site.url.href);
  await client.type(empty, { kind: 'selector', selector: '#q' }, 'hello');
  expect((await client.evaluate(empty, { source: '() => document.querySelector("#q").value' })).text).toContain(
    'hello',
  );
  expect((await client.screenshot(empty)).screenshotBase64.length).toBeGreaterThan(100);

  await client.click(empty, { kind: 'selector', selector: '#sign' });
  const popup = await popupOf(empty, 10_000);
  expect(popup.url).toBe(new URL('/signed-in', site.url).href);
  expect((await client.read(popup.id)).text).toContain('Signed in');
}, 60_000);
