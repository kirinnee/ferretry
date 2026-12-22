/**
 * "CONTINUE A PAST CONVERSATION" ON THE NEW FERRET PAGE, in a real browser (O8-12). The REAL New ferret page with the REAL
 * Conversation panel in its slot (`fixtures/new-ferret-continue-scene.tsx`), over the rows the REAL conversation index made from
 * synthetic transcripts held in memory. One phone, light: picking a conversation fills the Folder box, limits the runtime field to its
 * harness, and Create POSTs a start that names THAT conversation id, which the fake daemon resumes. No console error, no sideways scroll.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { LinkableConversation } from '../../../contract/index.ts';
import { ConversationIndex, type IndexSource } from '../../../daemon/links/lib/conversation-index.ts';
import { claudeRecord, codexRollout, MemoryHistory, memorySqlite, PARSERS } from '../../support/history-tree.ts';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;

const LOGIN = '3b1a4a52-0000-4000-8000-0000000000a1';
const DEPLOY = '3b1a4a52-0000-4000-8000-0000000000b2';
const CODEX = '3b1a4a52-0000-4000-8000-0000000000c3';

/** Three synthetic conversations, made by the real index: two of Claude Code (one kept by a ferret) and one of Codex. */
const makeRows = async (): Promise<readonly LinkableConversation[]> => {
  const claude = new MemoryHistory();
  const codex = new MemoryHistory();
  const talk = (text: string, at: string, cwd: string) =>
    `${claudeRecord('user', text, at, cwd)}\n${claudeRecord('assistant', 'ok', at, cwd)}\n`;
  claude.set(
    `projects/-work-app/${LOGIN}.jsonl`,
    `${talk('please look at the login test', '2026-10-12T09:00:00.000Z', '/work/app')}${JSON.stringify({ type: 'ai-title', aiTitle: 'Fix flaky login test' })}\n`,
  );
  claude.set(
    `projects/-work-ops/${DEPLOY}.jsonl`,
    talk('can you look at why the deploy script fails on mac?', '2026-10-10T09:00:00.000Z', '/work/ops'),
  );
  codex.set(
    `sessions/2026/10/11/rollout-2026-10-11T09-00-00-${CODEX}.jsonl`,
    codexRollout(CODEX, '/work/api', 'add pagination to the orders endpoint', '2026-10-11T09:00:00.000Z'),
  );
  const sources: IndexSource[] = [
    { harness: 'claude-code', parser: 'claude', kind: 'computer', label: 'owner', files: claude },
    { harness: 'codex', parser: 'codex', kind: 'computer', label: 'owner', files: codex },
  ];
  const index = new ConversationIndex({
    sqlite: () => memorySqlite(),
    sources: async () => sources,
    ferretNames: async () => new Map(),
    parsers: PARSERS,
    nowMs: () => 0,
  });
  await index.refresh();
  return index.query().conversations.map(found => found.row);
};

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
let rowsJson = '[]';

beforeAll(async () => {
  const rows = await makeRows();
  rowsJson = JSON.stringify(rows);
  directory = await mkdtemp(join(tmpdir(), 'ferretry-new-ferret-continue-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/new-ferret-continue-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/rows.json') return new Response(rowsJson, { headers: { 'content-type': 'application/json' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1440', width: 1_440, height: 1_000, phone: false },
  { name: '390', width: 390, height: 900, phone: true },
] as const;
type Variant = (typeof VARIANTS)[number];

const SWITCH = '[data-new-ferret-switch]';
const NEW_CHOICE = `${SWITCH} [role="radio"]:nth-child(1)`;
const CONTINUE_CHOICE = `${SWITCH} [role="radio"]:nth-child(2)`;

interface Recorded {
  route: string;
  body: unknown;
}

const withPage = async (
  variant: Variant,
  scheme: 'light' | 'dark',
  query: string,
  run: (tab: Page) => Promise<void>,
): Promise<void> => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    colorScheme: scheme,
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
  });
  try {
    const origin = server?.url.origin ?? '';
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const tab = await context.newPage();
    tab.setDefaultTimeout(15_000);
    const errors: string[] = [];
    tab.on('pageerror', error => errors.push(error.message));
    await tab.goto(`${origin}/?theme=studio-${scheme}${query}`);
    await tab.waitForSelector(SWITCH);
    await run(tab);
    expect(errors, 'no console error').toEqual([]);
  } finally {
    await context.close();
  }
};

const noSideways = async (tab: Page): Promise<void> => {
  const widths = await tab.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(widths.scroll, 'the page does not scroll sideways').toBeLessThanOrEqual(widths.client);
};

describe('New ferret: continue a past conversation', () => {
  const variant = VARIANTS[1];
  const scheme = 'light';

  it('390 light: picking a conversation fills the form, and Create resumes THAT conversation', () =>
    withPage(variant, scheme, '', async tab => {
      await tab.click(CONTINUE_CHOICE);
      await tab.waitForSelector(`[data-continue-row="${LOGIN}"]`);
      await tab.click(`[data-continue-row="${LOGIN}"]`);
      await tab.waitForSelector('[data-continue-action]');
      await tab.click('[data-continue-action]');
      await tab.waitForSelector('[data-new-ferret-picked]');
      const picked = await tab.evaluate(() => ({
        chip: document.querySelector('[data-new-ferret-picked]')?.textContent ?? '',
        listOpen: document.querySelector('[data-continue-row]') !== null,
        folder: document.querySelector<HTMLInputElement>('#fy-new-ferret-folder')?.value,
        harness: (window as unknown as { __harness?: string }).__harness,
        modeButtons: [...document.querySelectorAll('[aria-label="Ferret mode"] button')].map(
          button => button.textContent,
        ),
      }));
      expect(picked.chip).toContain('Fix flaky login test');
      expect(picked.listOpen, 'the list folds away once a conversation is picked').toBe(false);
      expect(picked.folder, 'the folder comes from the conversation').toBe('/work/app');
      expect(picked.harness, 'the runtime field is limited to the conversation’s harness').toBe('claude-code');
      expect(picked.modeButtons, 'the auto|interactive choice is still there').toEqual(['auto', 'interactive']);
      await noSideways(tab);

      await tab.fill('#fy-new-ferret-runtime', 'claude-default');
      await tab.fill('#fy-new-ferret-prompt', 'Carry on with the fix');
      await tab.getByRole('button', { name: 'Create ferret' }).click();
      await tab.waitForFunction(() => window.location.pathname !== '/d/fake/new');
      const starts = await tab.evaluate(() =>
        (window as unknown as { __calls: Recorded[] }).__calls.filter(call => call.route === 'POST /v1/ferrets'),
      );
      expect(starts).toHaveLength(1);
      expect(starts[0]?.body).toMatchObject({
        runtime: 'claude-default',
        folder: '/work/app',
        mode: 'auto',
        prompt: 'Carry on with the fix',
        harnessConversation: LOGIN,
        harness: 'claude-code',
      });
      // The fake daemon is honest: it resumes a conversation only when its index holds it for that harness, and the
      // ferret it answers with is the resumed one (`resumed-1`), never a fresh one (`fresh-1`).
      expect(
        await tab.evaluate(() => (window as unknown as { __resumed?: string }).__resumed),
        'the daemon resumed the ORIGINAL conversation',
      ).toBe(LOGIN);
      expect(await tab.evaluate(() => window.location.pathname), 'it opens the resumed ferret’s chat').toBe(
        '/d/fake/ferrets/resumed-1/chat',
      );
    }));
});
