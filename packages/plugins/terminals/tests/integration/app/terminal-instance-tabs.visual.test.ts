/**
 * TERMINALS AND JOBS ARE ONE TAB EACH ON THE SHELL'S REAL TAB ROW, in a real browser over fakes
 * (`fixtures/terminal-instance-tabs-scene.tsx`): the real deck and jobs section register through the real instance store, and
 * the shell's real `SideTabRow` (re-exported by `@ferretry/app/testing`) draws what it holds.
 *
 *  - one tab per terminal and one per opened job, each named for its terminal or job;
 *  - the opener rides the tab's note ("Opened by Kit" for a ferret's shell, "You" for a person's);
 *  - the in-use dot sits on the shell a ferret is typing into and on the job a ferret started, and on no other;
 *  - an exited job's tab says "ended".
 *
 * Set `FY_TERMINAL_INSTANCE_TABS_SHOTS_DIR` to keep `<name>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_TERMINAL_INSTANCE_TABS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-terminal-instance-tabs-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/terminal-instance-tabs-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the instance-tabs scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg" style="margin:0"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWS = [
  { name: '390', width: 390, phone: true },
  { name: '1280', width: 1_280, phone: false },
] as const;
const SCHEMES = ['light', 'dark'] as const;
// The default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. Every state still runs.
const CELLS = cells(VIEWS.flatMap(view => SCHEMES.map(scheme => ({ ...view, scheme }))));

interface Tab {
  readonly key: string;
  readonly title: string;
  readonly inUse: boolean;
  readonly ended: boolean;
  readonly visible: boolean;
}

describe('terminal and job instance tabs on the real tab row', () => {
  for (const { scheme, ...view } of CELLS)
    it(`${view.name} ${scheme}: one tab per terminal and per job, with opener, in-use dot and ended badge`, async () => {
      const context = await browser.newContext({
        viewport: { width: view.width, height: 700 },
        colorScheme: scheme,
        deviceScaleFactor: 1,
        hasTouch: view.phone,
        isMobile: view.phone,
      });
      const tab = await context.newPage();
      tab.setDefaultTimeout(8_000);
      const problems: string[] = [];
      tab.on('pageerror', error => problems.push(error.message));
      try {
        await tab.goto(`${server?.url.origin}/?theme=studio-${scheme}`);
        await tab.waitForFunction(() => '__tabs' in window);
        await settled(tab);
        const tabs = await tab.evaluate((): Tab[] =>
          [...document.querySelectorAll<HTMLElement>('[data-phone-chip]')].map(chip => ({
            key: chip.dataset.phoneChip ?? '',
            title: chip.title,
            inUse: chip.querySelector('[data-tab-status="working"]') !== null,
            ended: chip.querySelector('[data-tab-status="ended"]') !== null,
            visible: chip.getBoundingClientRect().width > 0,
          })),
        );
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `instance-tabs-${view.name}-${scheme}.png`) });
        const named = (label: string): Tab => {
          const found = tabs.find(item => item.title.startsWith(`${label} · `) || item.title === label);
          if (found === undefined) throw new Error(`no tab named ${label}: ${JSON.stringify(tabs)}`);
          return found;
        };
        expect(tabs.map(item => item.key).sort(), 'one tab per terminal and one per opened job').toEqual([
          'terminals.processes:aaaaaaaaaaa1',
          'terminals.processes:bbbbbbbbbbb2',
          'terminals.terminals:aaaa1111',
          'terminals.terminals:bbbb2222',
        ]);
        expect(
          tabs.every(item => item.visible),
          'every tab is drawn',
        ).toBe(true);

        const shell = named('dev shell');
        expect(shell.title, 'a ferret’s shell names the ferret typing into it').toContain('Opened by Kit');
        expect(shell.inUse, 'and shows the in-use dot').toBe(true);
        const bash = named('bash');
        expect(bash.title, 'a person’s shell says it was opened by you').toContain('Opened by You');
        expect(bash.inUse, 'a shell nobody is using has no dot').toBe(false);

        const running = named('dev-server');
        expect(running.title, 'a job a ferret started').toContain('Opened by A ferret');
        expect(running.inUse, 'is in use').toBe(true);
        expect(running.ended).toBe(false);
        const old = named('old-build');
        expect(old.ended, 'an exited job says ended').toBe(true);
        expect(old.inUse, 'and is not in use').toBe(false);
        expect(problems, 'the page raised nothing').toEqual([]);
      } finally {
        await context.close();
      }
    });
});
