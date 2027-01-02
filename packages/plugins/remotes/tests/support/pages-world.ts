import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { namedInProcesses, temporaryOf } from '../../agent/drivers/browser/page-system.ts';
import type { RemoteProcess, YesAllows } from '../../contract/index.ts';
import { FERRET, realCommandWorker } from './real-command-worker.ts';
import { until } from './real-worker.ts';

const STAND_IN = fileURLToPath(new URL('./page-stand-in.ts', import.meta.url));
/** The real one, with a real Chrome. */
export const REAL_PROGRAM = fileURLToPath(new URL('../../../browsers/daemon/worker/main.ts', import.meta.url));
export const ALL: readonly YesAllows[] = ['run', 'terminal', 'page'];
/** Another picture each time, and none of them small. */
const MOVING = `<canvas width="400" height="300"></canvas><script>
const pen = document.querySelector('canvas').getContext('2d');
const noise = pen.createImageData(400, 300);
const draw = () => {
  for (let at = 0; at < noise.data.length; at += 1) noise.data[at] = at % 4 === 3 ? 255 : Math.random() * 256;
  pen.putImageData(noise, 0, 0);
  requestAnimationFrame(draw);
};
draw();
</script>`;
type World = Awaited<ReturnType<typeof realCommandWorker>>;

/**
 * PAGES UNDER A YES: `fyw` as a real process, the relay's own class between, and the browser program, which is a made-up one (`page-stand-in.ts`)
 * unless a row is about Chrome itself. What is asked here is asked past this side's own rules, as a daemon that was taken over would. Each file that
 * asks has a world of its own.
 */
export function pagesWorld(browser = STAND_IN) {
  setDefaultTimeout(90_000);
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
    return { ask, lines, site: site.url, process: process_, ended: () => ended, end: () => process_.ended };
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
      fetch: request => {
        const { pathname } = new URL(request.url);
        if (pathname === '/moving') return new Response(MOVING, { headers: { 'content-type': 'text/html' } });
        return pathname === '/in'
          ? new Response('<p>hello</p>', {
              headers: { 'content-type': 'text/html', 'set-cookie': 'who=guest; Path=/' },
            })
          : new Response(`<p>you are ${request.headers.get('cookie') ?? 'nobody'}</p>`, {
              headers: { 'content-type': 'text/html' },
            });
      },
    });
    root = mkdtempSync(join(tmpdir(), 'fy-pages-'));
    const wrapper = join(root, 'fyd-browser-worker');
    writeFileSync(wrapper, `#!/bin/sh\nexec ${process.execPath} ${browser} "$@"\n`, { mode: 0o755 });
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

  return {
    world: () => world,
    root: () => root,
    began,
    pagesAre,
    folders,
    open,
    opened,
    seen,
    gone,
  };
}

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

/** A worker that is stopped while a page of it does not close; `when` another one is started in its place. */
export async function stoppedWithAPage(
  { world: theWorld, began, pagesAre, folders, opened, seen, gone }: ReturnType<typeof pagesWorld>,
  when: 'never' | 'once it is gone' | 'while it still goes',
): Promise<void> {
  await began();
  const world = theWorld();
  await world.allow(FERRET, 60, undefined, ALL);
  await opened();
  const [old = ''] = folders();
  const worker = world.child();
  expect(worker.pid ?? 0).toBeGreaterThan(1);
  const left = browserOf(worker.pid ?? 0, old);
  expect(left.length).toBeGreaterThan(3);
  // It hears no soft signal any more.
  for (const each of left) if (stillRuns(each)) process.kill(each.pid, 'SIGSTOP');
  const exit = new Promise<void>(done => worker.once('exit', () => done()));
  // As a service manager does it: every process of the worker is told at once, its keeper too.
  const keeper = keeperOf(worker.pid ?? 0);
  const kept = standing(keeper);
  expect(keeper).toBeGreaterThan(1);
  worker.kill('SIGTERM');
  process.kill(keeper, 'SIGTERM');
  if (when !== 'while it still goes') await exit;
  // Started again, a worker looks for what was left behind. After an uninstall nobody does.
  const from = performance.now();
  if (when !== 'never') await world.restart();
  await until('the old processes are gone', () => !left.some(stillRuns), 30_000);
  await gone(old);
  await exit;
  if (when === 'never') return;
  await pagesAre();
  await world.allow(FERRET, 60, undefined, ALL);
  const next = await opened();
  const stands = folders();
  expect(stands).toHaveLength(1);
  expect(await seen(next, '/in')).toContain('hello');
  // Nobody is left that could still end something of the old one: its keeper is gone, and the time of a hard end is over.
  await until('the old keeper is gone', () => kept === undefined || !stillRuns(kept), 20_000);
  await Bun.sleep(Math.max(500, 6_500 - (performance.now() - from)));
  expect(next.ended()).toBeUndefined();
  expect(folders()).toEqual(stands);
  expect(await seen(next)).toContain('you are who=guest');
}
