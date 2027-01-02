import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { waitFor } from '../../support/wait-for.ts';

/**
 * A PAGE UNDER A YES, as the worker starts it: the real program with `--host under-a-yes` over a real Chrome with its sandbox on. What is asked is
 * written to it as a daemon that checks nothing would, so each refusal is the program's own.
 */
const PROGRAM = join(import.meta.dir, '../../../daemon/worker/main.ts');
type Line = Readonly<Record<string, unknown>> & {
  readonly id?: number;
  readonly type?: string;
  readonly ok?: boolean;
  readonly error?: string;
  readonly result?: {
    readonly actedPageId: string;
    readonly text?: string;
    readonly pages?: readonly { id: string; url: string }[];
  };
};

/** Buttons that open an empty page first: one fills it itself, two send it on afterwards, as a sign-in does. */
const POPUPS = `<button id="own">own</button><button id="web">web</button><button id="disk">disk</button><script>
document.getElementById('own').onclick = () => { open('about:blank').document.write('<p>filled in here</p>'); };
for (const [id, to] of [['web', location.origin + '/opened'], ['disk', 'file:///etc/passwd']])
  document.getElementById(id).onclick = () => { const made = open('about:blank'); setTimeout(() => { made.location = to; }, 200); };
</script>`;

let root = '';
let site: ReturnType<typeof Bun.serve>;
let run: ReturnType<typeof spawn>;
let exited: Promise<number | null>;
const heard: Line[] = [];
const groups: string[] = [];
let next = 1;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'fy-under-yes-'));
  for (const name of ['home', 'tmp']) await mkdir(join(root, name), { mode: 0o700 });
  site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request =>
      new URL(request.url).pathname === '/report'
        ? new Response('numbers', { headers: { 'content-disposition': 'attachment; filename=report.csv' } })
        : new URL(request.url).pathname === '/popups'
          ? new Response(POPUPS, { headers: { 'content-type': 'text/html' } })
          : new Response(
              '<title>wiki</title><p id="c">the wiki</p><input id="q"><input id="f" type="file"><a id="get" href="/report">get</a>',
              {
                headers: { 'content-type': 'text/html' },
              },
            ),
  });
  run = spawn(process.execPath, [PROGRAM, '--host', 'under-a-yes'], {
    stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
    env: {
      PATH: process.env.PATH,
      HOME: join(root, 'home'),
      TMPDIR: join(root, 'tmp'),
      FYW_STATE: root,
      FYW_GROUPS_FD: '3',
      FYW_COMMAND: 'own.ferret.1.page',
      DISPLAY: ':77',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nowhere',
    },
  });
  exited = new Promise(done => run.once('close', done));
  createInterface({ input: run.stdout as NodeJS.ReadableStream }).on('line', line =>
    heard.push(JSON.parse(line) as Line),
  );
  createInterface({ input: run.stdio[3] as NodeJS.ReadableStream }).on('line', line => groups.push(line));
  run.stdin?.write(`${JSON.stringify({ view: { width: 900, height: 700 }, prefix: 'yes-a1-' })}\n`);
  await waitFor(() => heard.some(line => line.type === 'ready' || line.type === 'fatal'), 'the browser', {
    within: 45_000,
  });
}, 60_000);

afterAll(async () => {
  run.stdin?.end();
  await exited;
  await site.stop(true);
  await rm(root, { recursive: true, force: true });
});

const ask = async (method: string, params: object = {}): Promise<Line> => {
  const id = next++;
  run.stdin?.write(`${JSON.stringify({ id, method, params })}\n`);
  await waitFor(() => heard.some(line => line.id === id), method, { within: 30_000 });
  return heard.find(line => line.id === id) as Line;
};
const open = async (path = '/'): Promise<string> =>
  (await ask('newPage', { url: new URL(path, site.url).href })).result?.actedPageId ?? '';
const worked = async (pageId: string, source: string): Promise<string> =>
  (await ask('evaluate', { pageId, source })).result?.text ?? '';

/** Every process of the group Chrome was started in. */
const members = (): readonly number[] =>
  readdirSync('/proc').flatMap(name => {
    if (!/^\d+$/u.test(name)) return [];
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'latin1');
      return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2] === groups[0]?.slice(1) ? [Number(name)] : [];
    } catch {
      return [];
    }
  });

test('it says which list it holds before anything else, and is open only once a page has answered', async () => {
  expect(heard.slice(0, 2)).toEqual([{ type: 'list', list: 'under-a-yes' }, { type: 'ready' }]);
  // What it tried by itself is no page of the daemon's.
  const page = await open();
  expect(page).toStartWith('yes-a1-');
  const pages = (await ask('location', { pageId: page })).result?.pages ?? [];
  expect(pages.filter(each => each.url !== 'about:blank').map(each => each.url)).toEqual([site.url.href]);
});

test('a ferret works with it as with any page', async () => {
  // An empty one first, as a person opens a tab, and then an address in it.
  const pageId = (await ask('newPage')).result?.actedPageId ?? '';
  expect((await ask('navigate', { pageId, url: site.url.href })).ok).toBe(true);
  const box = { kind: 'selector', selector: '#q' };
  expect((await ask('read', { pageId, target: { kind: 'selector', selector: '#c' } })).result?.text).toContain(
    'the wiki',
  );
  expect((await ask('type', { pageId, target: box, text: 'hello' })).ok).toBe(true);
  expect(await worked(pageId, '() => document.querySelector("#q").value')).toContain('hello');
  expect((await ask('screenshot', { pageId })).ok).toBe(true);
  expect(
    (await ask('lifecycle', { pageId, request: { op: 'emulate', emulation: { media: 'print' } } })).error ?? '',
  ).not.toContain('permissions');
});

test('what is not for a page under a yes is refused there', async () => {
  const pageId = await open();
  const url = site.url.href;
  for (const [method, params, words] of [
    ['newPage', { url, incognito: true }, 'ordinary one'],
    ['newPage', { url, secureContext: 'x' }, 'ordinary one'],
    ['newPage', { url: 'file:///etc/passwd' }, 'web addresses only'],
    ['navigate', { pageId, url: 'file:///etc/passwd' }, 'web addresses only'],
    ['navigate', { pageId, url: 'chrome://version' }, 'web addresses only'],
    ['pdf', { pageId }, 'PDFs'],
    ['download', { pageId }, 'Downloads'],
    [
      'upload',
      { pageId, target: { kind: 'selector', selector: '#f' }, paths: ['/etc/passwd'], mode: 'input' },
      'uploads',
    ],
    ['copyRead', { pageId, target: { kind: 'selector', selector: '#c' }, part: 'text' }, 'Nothing that is saved'],
    ['clipboardRead', { pageId }, 'Nothing that is saved'],
    ['inputType', { pageId }, 'Nothing that is saved'],
    [
      'lifecycle',
      { pageId, request: { op: 'emulate', emulation: { permissions: ['geolocation'] } } },
      'no permissions',
    ],
  ] as const) {
    const said = await ask(method, params);
    expect([method, said.ok, said.error]).toEqual([method, false, expect.stringContaining(words)]);
  }
  // Still the page it was, it holds no file, and it does not bring itself to one.
  const box = { kind: 'selector', selector: '#c' };
  expect((await ask('read', { pageId, target: box })).result?.text).toContain('the wiki');
  expect(await worked(pageId, '() => document.querySelector("#f").files.length')).toBe('0');
  await worked(pageId, '() => { location.href = "file:///etc/passwd"; }');
  await Bun.sleep(300);
  const now = (await ask('location', { pageId })).result?.pages?.find(each => each.id === pageId);
  expect(now?.url).toStartWith('http://');
});

test('a page may open an empty one, fill it or send it to the web; to that disk it does not come', async () => {
  const pageId = await open('/popups');
  const pages = async () => (await ask('location', { pageId })).result?.pages ?? [];
  /** Presses one button and answers the page that came by it, once it stands where it should. */
  const made = async (button: string, at: string) => {
    const before = new Set((await pages()).map(each => each.id));
    await ask('click', { pageId, target: { kind: 'selector', selector: button } });
    for (let turn = 0; turn < 80; turn += 1) {
      const came = (await pages()).find(each => !before.has(each.id) && each.url === at);
      if (came !== undefined) return came.id;
      await Bun.sleep(250);
    }
    throw new Error(`${button} opened nothing at ${at}: ${JSON.stringify(await pages())}`);
  };
  const words = async (id: string) => await ask('read', { pageId: id, target: { kind: 'selector', selector: 'body' } });
  expect((await words(await made('#own', 'about:blank'))).result?.text).toContain('filled in here');
  expect((await words(await made('#web', new URL('/opened', site.url).href))).result?.text).toContain('the wiki');
  const sent = await made('#disk', 'about:blank');
  await Bun.sleep(1_500);
  expect((await pages()).filter(each => each.url.startsWith('file:'))).toEqual([]);
  expect(JSON.stringify(await words(sent))).not.toContain('root:');
});

test('a download a page begins leaves nothing on that disk', async () => {
  const pageId = await open();
  await ask('click', { pageId, target: { kind: 'selector', selector: '#get' } });
  await Bun.sleep(1_500);
  const files = await readdir(root, { recursive: true });
  expect(files.filter(file => /report|\.crdownload$|Downloads/u.test(file))).toEqual([]);
});

test.skipIf(process.platform !== 'linux')(
  'Chrome: its sandbox stands, no port of it is open, and it knows nothing of a desktop',
  async () => {
    await open();
    const all = members();
    expect(all.length).toBeGreaterThan(3);
    const lines = all.map(pid => readFileSync(`/proc/${pid}/cmdline`, 'latin1').replaceAll('\0', ' '));
    expect(lines.filter(line => /--no-sandbox|--remote-debugging-port/u.test(line))).toEqual([]);
    // What draws and what fetches stands behind it as well as a page itself.
    const pages = all.filter((_pid, at) => /--type=(renderer|gpu-process)/u.test(lines[at] ?? ''));
    expect(lines.filter(line => line.includes('--type=gpu-process')).length).toBeGreaterThan(0);
    expect(pages.length).toBeGreaterThan(1);
    // 2: system calls are filtered.
    for (const pid of pages) expect(readFileSync(`/proc/${pid}/status`, 'latin1')).toMatch(/^Seccomp:\t2$/mu);
    const listening = new Set(
      ['tcp', 'tcp6'].flatMap(kind =>
        readFileSync(`/proc/net/${kind}`, 'latin1')
          .split('\n')
          .map(line => line.trim().split(/\s+/u))
          .filter(line => line[3] === '0A')
          .map(line => `socket:[${line[9]}]`),
      ),
    );
    const held = all.flatMap(pid => {
      try {
        return readdirSync(`/proc/${pid}/fd`).map(fd => readlinkSync(`/proc/${pid}/fd/${fd}`));
      } catch {
        return [];
      }
    });
    expect(held.filter(file => listening.has(file))).toEqual([]);
    const first = readFileSync(`/proc/${groups[0]?.slice(1)}/environ`, 'latin1').split('\0');
    expect(first).toContain('FYW_COMMAND=own.ferret.1.page');
    expect(first.filter(word => /^(DISPLAY|DBUS_SESSION_BUS_ADDRESS)=/u.test(word))).toEqual([]);
  },
);

test('when the worker lets go, every process of it ends', async () => {
  run.stdin?.end();
  await exited;
  expect(members()).toEqual([]);
  expect(groups).toEqual([groups[0] ?? '', `-${groups[0]?.slice(1)}`]);
}, 30_000);

test('a Chrome that starts and dies was never open, and one that is too old is not tried', async () => {
  const folder = join(root, 'bin');
  await mkdir(folder);
  const program = join(folder, 'chrome');
  const tried = async (version: string, last: string): Promise<readonly string[]> => {
    await writeFile(
      program,
      `#!/bin/sh\n[ "$1" = --version ] && echo "Google Chrome ${version}" && exit 0\n${last}\n`,
      { mode: 0o755 },
    );
    const other = Bun.spawn([process.execPath, PROGRAM, '--host', 'under-a-yes'], {
      stdin: 'pipe',
      stdout: 'pipe',
      env: { PATH: process.env.PATH, HOME: root, FYW_STATE: join(root, 'other'), FY_CHROME_BIN: program },
    });
    other.stdin.write(`${JSON.stringify({ view: { width: 900, height: 700 }, prefix: 'a-' })}\n`);
    await other.stdin.flush();
    const said = await new Response(other.stdout).text();
    await other.exited;
    return said.trim().split('\n').slice(1);
  };
  expect(await tried('141.0.7390.1', 'exit 1')).toEqual([
    '{"type":"fatal","error":"The Chrome there is too old for this. Update Google Chrome there.","why":"old"}',
  ]);
  expect(await tried('154.0.1.2', 'echo "FATAL: No usable sandbox! If you are" >&2; exit 133')).toEqual([
    '{"type":"fatal","error":"Chrome cannot protect itself there. Install Google Chrome from its package there.","why":"package"}',
  ]);
  expect((await tried('154.0.1.2', 'echo "it broke" >&2; exit 1')).join()).toContain(
    'did not open a page there: it broke',
  );
}, 60_000);
