import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { namedInProcesses, temporaryOf } from '../../agent/drivers/browser/page-system.ts';
import type { RemoteProcess, YesAllows } from '../../contract/index.ts';
import { FERRET, realCommandWorker } from '../support/real-command-worker.ts';
import { until } from '../support/real-worker.ts';

/**
 * PAGES UNDER A YES, all of it real: `fyw` as a process, the relay's own class between, the browser program, a Chrome with its sandbox on. What is
 * asked here is asked past this side's own rules, as a daemon that was taken over would.
 */
setDefaultTimeout(90_000);
const PROGRAM = fileURLToPath(new URL('../../../browsers/daemon/worker/main.ts', import.meta.url));
const OTHER = 'mother12-0022ccdd';
const ALL: readonly YesAllows[] = ['run', 'terminal', 'page'];
type World = Awaited<ReturnType<typeof realCommandWorker>>;
let world: World;
let root = '';
let site: ReturnType<typeof Bun.serve>;
let nextId = 0;

const began = async (program = 'fyd-browser-worker', says = 'page'): Promise<void> => {
  world = await realCommandWorker({
    env: { FYW_BROWSER_PROGRAM: join(root, program), FYW_STATE: join(root, 'state') },
  });
  await pagesAre(says);
};
const pagesAre = async (says = 'page'): Promise<void> => {
  await until(says, () => world.commands.workers()[0]?.can.includes(says) ?? false, 60_000).catch((error: Error) => {
    throw new Error(`${error.message}; the worker said: ${world.output().slice(-2_000)}`);
  });
};
const folder = (): string => join(root, 'state', 'pages');
/** Every folder of an open browser. */
const folders = (): readonly string[] =>
  existsSync(folder())
    ? readdirSync(folder()).flatMap(own => readdirSync(join(folder(), own)).map(name => join(folder(), own, name)))
    : [];

const open = async (ferret = FERRET, allowed = () => true) => {
  nextId += 1;
  return await world.pages.open(
    world.worker,
    {
      id: `page${String(nextId).padStart(12, '0')}`,
      ferret,
      view: { width: 900, height: 700 },
      prefix: `yes-${nextId}-`,
    },
    allowed,
  );
};
/** A browser that is open, driven by lines as the browser client does. */
async function driven(process_: RemoteProcess) {
  const lines: Record<string, unknown>[] = [];
  let ended: { code: number | null; sentence: string } | undefined;
  void process_.ended.then(end => {
    ended = end;
  });
  void (async () => {
    let text = '';
    const decoder = new TextDecoder();
    for await (const chunk of process_.output as unknown as AsyncIterable<Uint8Array>) {
      text += decoder.decode(chunk, { stream: true });
      const parts = text.split('\n');
      text = parts.pop() ?? '';
      for (const part of parts) lines.push(JSON.parse(part) as Record<string, unknown>);
    }
  })();
  let id = 0;
  const ask = async (method: string, params: object = {}) => {
    const own = ++id;
    process_.write(`${JSON.stringify({ id: own, method, params })}\n`);
    await until(`${method} is answered`, () => lines.some(line => line.id === own) || ended !== undefined, 30_000);
    return lines.find(line => line.id === own) as
      | { ok: boolean; error?: string; result?: { actedPageId: string; text?: string } }
      | undefined;
  };
  await until('the browser says it is ready', () => lines[0]?.type === 'ready');
  return { ask, process: process_, ended: () => ended, end: () => process_.ended };
}
const opened = async (ferret = FERRET) => {
  const answer = await open(ferret);
  if (!answer.ok) throw new Error(`${answer.sentence}; the worker said: ${world.output().slice(-1_500)}`);
  return await driven(answer.process);
};
const seen = async (browser: Awaited<ReturnType<typeof driven>>, path = '/'): Promise<string> => {
  const pageId = (await browser.ask('newPage', { url: new URL(path, site.url).href }))?.result?.actedPageId;
  return (await browser.ask('read', { pageId }))?.result?.text ?? '';
};

beforeAll(async () => {
  site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request =>
      new URL(request.url).pathname === '/in'
        ? new Response('<p>hello</p>', { headers: { 'content-type': 'text/html', 'set-cookie': 'who=guest; Path=/' } })
        : new Response(`<p>you are ${request.headers.get('cookie') ?? 'nobody'}</p>`, {
            headers: { 'content-type': 'text/html' },
          }),
  });
  root = mkdtempSync(join(tmpdir(), 'fy-pages-'));
  const wrapper = join(root, 'fyd-browser-worker');
  writeFileSync(wrapper, `#!/bin/sh\nexec ${process.execPath} ${PROGRAM} "$@"\n`, { mode: 0o755 });
});
afterEach(async () => await world.stop());
afterAll(async () => {
  await site?.stop(true);
  rmSync(root, { recursive: true, force: true });
});

const gone = async (place: string): Promise<void> => {
  await until('the folders are gone', () => !existsSync(place) && !existsSync(temporaryOf(place)), 20_000);
  expect(namedInProcesses(place)).toBe(false);
};

test('one browser for a yes that covers pages, in a folder of its own, and it goes with the yes', async () => {
  await began();
  // Nobody without a yes, with one for commands, or with another ferret's.
  expect(await open()).toEqual({ ok: false, sentence: expect.stringContaining('Ask anew') });
  expect((await world.allow(FERRET, 60, undefined, ['run', 'terminal'])).kind).toBe('ok');
  expect(await open()).toEqual({ ok: false, sentence: 'The yes for this ferret does not cover web pages. Ask anew.' });
  await world.allow(FERRET, 60, undefined, ALL);
  expect(await open(OTHER)).toEqual({ ok: false, sentence: expect.stringContaining('Ask anew') });
  expect(await open(FERRET, () => false)).toEqual({ ok: false, sentence: 'Nothing allows pages there any more.' });
  expect(folders()).toEqual([]);

  await world.allow(OTHER, 60, undefined, ALL);
  const mine = await opened();
  expect(await seen(mine, '/in')).toContain('hello');
  expect(await seen(mine)).toContain('you are who=guest');
  const [own = ''] = folders();
  expect(statSync(own).mode & 0o777).toBe(0o700);
  expect(statSync(temporaryOf(own)).mode & 0o777).toBe(0o700);
  expect(namedInProcesses(own)).toBe(true);
  expect(await open()).toEqual({ ok: false, sentence: expect.stringContaining('runs there already') });

  // Another yes has another browser: no sign-in is shared. Nothing of either stands in the user's own home (`.bun` is what runs this test).
  const theirs = await opened(OTHER);
  expect(await seen(theirs)).toContain('you are nobody');
  expect(folders()).toHaveLength(2);
  expect(readdirSync(world.home).filter(name => !['worker', '.bun'].includes(name))).toEqual([]);

  // A second yes while it stands: the same browser, the same sign-in.
  await world.allow(FERRET, 30, undefined, ALL);
  expect(await seen(mine)).toContain('you are who=guest');
  theirs.process.close();
  await theirs.end();
  expect(folders()).toEqual([own]);

  // A yes that covers less closes it, and so does its end.
  await world.allow(FERRET, 60, undefined, ['run']);
  await gone(own);
  await world.allow(FERRET, 60, undefined, ALL);
  const again = await opened();
  const [second = ''] = folders();
  world.commands.over(world.worker, FERRET);
  expect((await again.end()).linkLost).toBeUndefined();
  await gone(second);
});

test('a second worker of the same user starts and ends: the page of the first stands, and its folder too', async () => {
  await began();
  await world.allow(FERRET, 60, undefined, ALL);
  const browser = await opened();
  expect(await seen(browser, '/in')).toContain('hello');
  const mine = folders();
  expect(mine).toHaveLength(1);
  // Chrome would make a folder anew that was taken from under it, so it is asked whether it is the very same one.
  const same = () => folders().map(each => [each, statSync(each).ino, existsSync(join(each, 'home'))]);
  const before = same();
  // Another daemon's: keys of its own, the same place for what it keeps.
  const second = await realCommandWorker({
    env: { FYW_BROWSER_PROGRAM: join(root, 'fyd-browser-worker'), FYW_STATE: join(root, 'state') },
  });
  try {
    // It has looked for what was left behind, and has had its own try of a browser.
    await until('the second says page', () => second.commands.workers()[0]?.can.includes('page') ?? false, 60_000);
  } finally {
    await second.stop();
  }
  expect(same()).toEqual(before);
  expect(await seen(browser)).toContain('you are who=guest');
});

test('the link lost, and the worker killed hard: the browser ends there and its folder goes', async () => {
  await began();
  await world.allow(FERRET, 60, undefined, ALL);
  const browser = await opened();
  const [first = ''] = folders();
  for (const socket of [...world.relay.sockets]) socket.close();
  expect((await browser.end()).linkLost).toBe(true);
  await gone(first);

  await pagesAre();
  // The yes is still there for the next link; what it opened is not.
  const next = await opened();
  expect(await seen(next)).toContain('you are nobody');
  const [second = ''] = folders();
  world.child().kill('SIGKILL');
  await gone(second);
});

interface Standing {
  readonly pid: number;
  readonly parent: number;
  readonly group: number;
  readonly began: string;
}
const standing = (pid: number): Standing | undefined => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'latin1');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { pid, parent: Number(fields[1]), group: Number(fields[2]), began: fields[19] ?? '' };
  } catch {
    return undefined;
  }
};
const saysOf = (pid: number, file: 'cmdline' | 'environ'): string => {
  try {
    return readFileSync(`/proc/${pid}/${file}`, 'latin1');
  } catch {
    return '';
  }
};
/**
 * The browser of the worker this row started, by number and by when each began: that worker's children but its keeper, and what descends from them.
 * It goes down by the parent's number and never searches by a name, for these processes are sent a signal. The folder is a check alone.
 */
function browserOf(worker: number, place: string): readonly Standing[] {
  const all = readdirSync('/proc').flatMap(name => (/^\d+$/u.test(name) ? (standing(Number(name)) ?? []) : []));
  const below = (parent: number): readonly Standing[] =>
    all.filter(each => each.parent === parent).flatMap(each => [each, ...below(each.pid)]);
  const browser = all
    .filter(each => each.parent === worker && each.pid !== keeperOf(worker))
    .flatMap(each => [each, ...below(each.pid)]);
  const own = standing(process.pid)?.group;
  if (own === undefined || browser.some(each => each.pid === process.pid || each.group === own))
    throw new Error('this is not the browser alone');
  expect(
    browser.some(each => saysOf(each.pid, 'environ').includes(place) || saysOf(each.pid, 'cmdline').includes(place)),
  ).toBe(true);
  return browser;
}
/** The keeper of this worker: the one of its own children that it started with that word. */
const keeperOf = (worker: number): number =>
  Number(
    readdirSync('/proc').find(
      name => standing(Number(name))?.parent === worker && saysOf(Number(name), 'cmdline').includes('__keep'),
    ) ?? 0,
  );
const stillRuns = ({ pid, began }: Standing): boolean =>
  standing(pid)?.began === began && saysOf(pid, 'cmdline') !== '';

test.skipIf(process.platform !== 'linux').each(['never', 'once it is gone', 'while it still goes'])(
  'stopped with a page that does not close, and started again %s: nothing of the old one is left, and a new page stands',
  async when => {
    await began();
    await world.allow(FERRET, 60, undefined, ALL);
    await opened();
    const [old = ''] = folders();
    const worker = world.child();
    const left = browserOf(worker.pid ?? 0, old);
    expect(left.length).toBeGreaterThan(3);
    // It hears no soft signal any more.
    for (const { pid } of left) process.kill(pid, 'SIGSTOP');
    const exit = new Promise<void>(done => worker.once('exit', () => done()));
    // As a service manager does it: every process of the worker is told at once, its keeper too.
    const keeper = keeperOf(worker.pid ?? 0);
    expect(keeper).toBeGreaterThan(1);
    worker.kill('SIGTERM');
    process.kill(keeper, 'SIGTERM');
    if (when !== 'while it still goes') await exit;
    // Started again, a worker looks for what was left behind. After an uninstall nobody does.
    if (when !== 'never') await world.restart();
    await until('the old processes are gone', () => !left.some(stillRuns), 30_000);
    await gone(old);
    await exit;
    if (when === 'never') return;
    await pagesAre();
    await world.allow(FERRET, 60, undefined, ALL);
    const next = await opened();
    const standing = folders();
    expect(standing).toHaveLength(1);
    expect(await seen(next, '/in')).toContain('hello');
    await Bun.sleep(8_000);
    expect(next.ended()).toBeUndefined();
    expect(folders()).toEqual(standing);
    expect(await seen(next)).toContain('you are who=guest');
  },
);

test('a browser program from before this opens nothing, and the hello says why', async () => {
  writeFileSync(join(root, 'older'), '#!/bin/sh\necho \'{"type":"ready"}\'\nread -r launch\n', { mode: 0o755 });
  await began('older', 'nopageupdate');
  expect(world.commands.workers()[0]?.can).toEqual(['run', 'terminal', 'nopageupdate']);
});
