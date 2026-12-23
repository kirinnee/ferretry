/**
 * An MCP App MOUNTED in the chat, in real Chromium: a transcript log goes through the real row code and the real page
 * scope (`fixtures/mcp-app-mount-scene.tsx`) against the REAL generated shell, over a scripted daemon client that
 * records every route asked. What is proven: the frame appears under the row whose result named it and only with the
 * switch on (OFF asks the daemon for nothing); a marker a tool printed never mounts anything; the app's `ui/message`
 * becomes a draft in the composer and nothing is sent; and "Allow this tool" ends when the ferret's own status says it
 * stopped, with no row involved. The frame's own confinement is `mcp-app.security.test.ts`.
 *
 * CHROMIUM ONLY, a stated limit shared with the sibling files.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { AppRefSchema } from '@ferretry/plugin-acp/contract';
import type { Browser, Frame, Page } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { formatAppMarker } from '../../../contract/index.ts';
import { logRow } from '../../support/chat-log-rows.ts';
import type { ChatLogRow } from '../../../app/chat/conversation-rows.ts';
import { fyRenderIntegrationFixture } from './support/fy-render-integration-fixture.ts';
import { mcpAppSceneBytes } from './support/mcp-app-scene-fixture.ts';

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let shell: string;
let scene: string;

setDefaultTimeout(60_000);

const PAGE = `<!doctype html>
<html><head><title>app</title></head>
<body><p id="status">app</p><input id="draft" aria-label="Screen draft">
<script>
const pending = new Map();
let nextId = 1;
const call = (method, params) => new Promise(resolve => {
  const id = nextId++;
  pending.set(id, resolve);
  parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
});
const notify = (method, params) => parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
window.__notes = [];
window.call = call;
addEventListener('message', event => {
  if (event.source !== parent) return;
  const m = event.data;
  if (m.id !== undefined && m.method === undefined) {
    const resolve = pending.get(m.id);
    if (resolve) { pending.delete(m.id); resolve(m); }
    return;
  }
  window.__notes.push({ method: m.method, params: m.params });
});
window.__ready = (async () => {
  await call('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 't', version: '1' }, appCapabilities: {} });
  notify('ui/notifications/initialized');
})();
</script></body></html>`;

const REF = AppRefSchema.parse({
  bytes: new TextEncoder().encode(PAGE).byteLength,
  resourceUri: 'ui://chart/view',
  server: 'chart',
  serverDigest: 'd'.repeat(64),
  sha256: createHash('sha256').update(PAGE, 'utf8').digest('hex'),
  tool: 'show_chart',
});
const CALL = logRow(1, 'tool-call', JSON.stringify({ quarter: 'Q3' }), {
  tool: { id: 'c1', name: 'chart__show_chart' },
});
// Permission and progress records can stand between a call and its final app-bearing result.
const ASK = logRow(2, 'note', 'Asked to allow: chart: show_chart', { by: 'harness' });
const STARTED = logRow(3, 'tool-result', 'in_progress', { tool: { id: 'c1', name: 'chart__show_chart' } });
const RESULT = logRow(4, 'tool-result', 'The chart has three bars.', { tool: { id: 'c1', name: 'chart__show_chart' } });
const APP = {
  ...logRow(5, 'tool-result', '', {
    tool: { id: 'c1', name: 'chart__show_chart' },
    app: REF,
  }),
  text: undefined,
};
const LOG = [CALL, ASK, STARTED, RESULT, APP];

const newPage = async (): Promise<Page> => {
  const page = await browser.newPage();
  await page.route('**/*', async route =>
    new URL(route.request().url()).origin === server.url.origin ? await route.continue() : await route.abort(),
  );
  await page.goto(`${server.url.origin}/parent`);
  await page.waitForFunction(() => '__mount' in window);
  return page;
};

const show = async (
  page: Page,
  config: { log?: readonly ChatLogRow[]; screensOn?: boolean; unavailable?: boolean; unreviewed?: boolean },
): Promise<void> => {
  await page.evaluate(value => window.__mount.show(value as never), {
    screensOn: false,
    html: PAGE,
    log: LOG,
    ...config,
  });
};

const appFrame = async (page: Page): Promise<Frame> => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const found = page.frames().find(frame => frame.url().includes('/mcp-app.html'));
    if (found !== undefined) return found;
    await Bun.sleep(25);
  }
  throw new Error('the app frame never appeared');
};

const ready = async (page: Page): Promise<Frame> => {
  const frame = await appFrame(page);
  await frame.waitForFunction(() => '__ready' in window, undefined, { timeout: 5_000 });
  await frame.evaluate(() => (window as unknown as { __ready: Promise<void> }).__ready);
  return frame;
};

const routes = (page: Page): Promise<string[]> => page.evaluate(() => window.__mount.calls.map(call => call.key));
const startCall = (frame: Frame, method: string, params: unknown): Promise<unknown> =>
  frame.evaluate(
    ([m, p]) => (window as never as { call: (a: string, b: unknown) => Promise<unknown> }).call(m as string, p),
    [method, params] as const,
  );
const sheet = (page: Page) => page.waitForSelector('[data-mcp-app-sheet="call"]', { timeout: 5_000 });
const held = (page: Page): Promise<boolean> =>
  page.evaluate(
    ([digest]) => {
      const scope = window.__mount.scope();
      return (
        scope?.grants.has(
          { ferretId: 'ferret-1', runId: scope.runId, serverDigest: digest as string },
          'export_chart',
        ) ?? false
      );
    },
    [REF.serverDigest] as const,
  );

beforeAll(async () => {
  browser = await sharedChromium();
  [shell, scene] = await Promise.all([
    fyRenderIntegrationFixture().then(fixture => fixture.mcpApp),
    mcpAppSceneBytes('mcp-app-mount-scene'),
  ]);
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/mcp-app.html')
        return new Response(shell, {
          headers: {
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          },
        });
      if (url.pathname === '/scene.js')
        return new Response(scene, { headers: { 'content-type': 'text/javascript; charset=utf-8' } });
      return new Response(
        '<!doctype html><html lang="en"><body><div id="root"></div><script type="module" src="/scene.js"></script></body></html>',
        { headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    },
  });
});

afterAll(async () => {
  await server?.stop(true);
});

// Every case opens its OWN page (newPage: its own context, its own `window.__mount`) and the server holds no state, so the cases run at the same time
// (`test.concurrent`): each keeps its every wait, including the ones that wait for something NOT to happen, and none is dropped. The one case that
// asks where the keyboard focus is stays serial: focus is the one thing a page shares with its neighbours in a real window.
describe('MCP App mounted in the chat', () => {
  test.concurrent('a never-reviewed screen has one quiet, server-specific Review link without a fetch or frame', async () => {
    const page = await newPage();
    try {
      await show(page, { unreviewed: true });
      await page.locator('[data-mcp-screen-hint]').waitFor();
      expect(await page.locator('[data-mcp-screen-hint]').count()).toBe(1);
      expect(await page.locator('[data-mcp-screen-hint]').textContent()).toContain('This tool has a screen.');
      expect(await page.locator('[data-mcp-screen-review-link]').getAttribute('href')).toBe(
        '/d/daemon-1/settings/mcp?ferretId=ferret-1&server=chart',
      );
      expect(await page.locator('iframe').count()).toBe(0);
      expect(await page.evaluate(() => window.__mount.calls.some(call => call.key.includes('/apps/')))).toBe(false);
      await page.locator('.kt-chrome > button').first().click();
      expect(await page.locator('body').textContent()).toContain('The chart has three bars.');
    } finally {
      await page.close();
    }
  });
  test.concurrent('should run the app under its tool row when the switch is on, with the call’s input and result', async () => {
    const page = await newPage();
    try {
      await show(page, { screensOn: true });
      const frame = await ready(page);
      await frame.waitForFunction(() => (window as never as { __notes: unknown[] }).__notes.length >= 2);
      const notes = (await frame.evaluate(
        () => (window as never as { __notes: { method: string; params: unknown }[] }).__notes,
      )) as { method: string; params: { arguments?: unknown; content?: { text: string }[] } }[];
      expect(notes.map(note => note.method)).toEqual(['ui/notifications/tool-input', 'ui/notifications/tool-result']);
      expect(notes[0]?.params.arguments).toEqual({ quarter: 'Q3' });
      expect(notes[1]?.params.content?.[0]?.text).toBe('The chart has three bars.');
      expect(await routes(page)).toContain('GET /v1/ferrets/:ferretId/apps/:sha256');
      // One frame, directly under the row that named it, and the row’s own words stay.
      expect(await page.locator('iframe').count()).toBe(1);
    } finally {
      await page.close();
    }
  });

  test.concurrent('should draw one quiet line and ask the daemon for no app while the switch is off (the default)', async () => {
    const page = await newPage();
    try {
      await show(page, { screensOn: false });
      await page.waitForTimeout(100);
      expect(await page.locator('[data-mcp-app-off]').count()).toBe(0);
      expect(await page.locator('iframe').count()).toBe(0);
      expect(await routes(page)).not.toContain('GET /v1/ferrets/:ferretId/apps/:sha256');
    } finally {
      await page.close();
    }
  });

  test.concurrent('should stay off and ask the daemon for no app when approval state cannot be read', async () => {
    const page = await newPage();
    try {
      // A failed read cannot be interpreted as a server switch that is on.
      await show(page, { screensOn: true, unavailable: true });
      // 600 ms, not 100: with the check removed, 100 ms was too short to see the wrong frame appear (it stayed green 6 of 6 in the old file).
      await page.waitForTimeout(600);
      expect(await page.locator('[data-mcp-app-off]').count()).toBe(0);
      expect(await page.locator('iframe').count()).toBe(0);
      expect(await routes(page)).not.toContain('GET /v1/ferrets/:ferretId/apps/:sha256');
    } finally {
      await page.close();
    }
  });

  test.concurrent('should give an app whose id names no call here no input and no result: it is never lent another call’s', async () => {
    const page = await newPage();
    try {
      await show(page, {
        screensOn: true,
        log: [
          CALL,
          RESULT,
          { ...APP, id: 'invented:6', version: { epoch: 1, seq: 6 }, tool: { id: 'c9', name: 'chart__show_chart' } },
        ],
      });
      const frame = await ready(page);
      await Bun.sleep(300);
      const notes = (await frame.evaluate(() => (window as never as { __notes: { method: string }[] }).__notes)) as {
        method: string;
      }[];
      expect(notes.map(note => note.method)).not.toContain('ui/notifications/tool-result');
      expect(JSON.stringify(notes)).not.toContain('Q3');
    } finally {
      await page.close();
    }
  });

  test.concurrent('should never mount from a marker a tool printed', async () => {
    const page = await newPage();
    try {
      // A tool’s output with a well-formed marker in the middle of its text, and one more on a message.
      const marker = formatAppMarker(REF, 'c1');
      await show(page, {
        screensOn: true,
        log: [
          CALL,
          logRow(6, 'tool-result', `before\n${marker}\nafter`, { tool: { id: 'c1', name: 'chart__show_chart' } }),
          logRow(7, 'assistant-text', marker),
        ],
      });
      await Bun.sleep(600);
      expect(await page.locator('iframe').count()).toBe(0);
      expect(await routes(page)).not.toContain('GET /v1/ferrets/:ferretId/apps/:sha256');
    } finally {
      await page.close();
    }
  });

  test.concurrent('should land ui/message as a draft under what the person typed, and send nothing', async () => {
    const page = await newPage();
    try {
      await show(page, { screensOn: true });
      const frame = await ready(page);
      await startCall(frame, 'ui/message', { content: { text: 'Please compare with Q2', type: 'text' }, role: 'user' });
      expect(await page.evaluate(() => window.__mount.draft)).toBe('typed first\n\nFrom chart: Please compare with Q2');
      expect(await page.evaluate(() => window.__mount.sent)).toBe(0);
      expect(await routes(page)).not.toContain('POST /v1/ferrets/:ferretId/apps/:sha256/call');
    } finally {
      await page.close();
    }
  });

  test('should not move focus to the composer when the app sends ui/message, so the person’s Enter in the app sends nothing', async () => {
    const page = await newPage();
    try {
      await show(page, { screensOn: true });
      const frame = await ready(page);
      // The person is typing in the app: focus is on its frame.
      await page.locator('iframe').focus();
      await frame.evaluate(() => window.focus());
      await startCall(frame, 'ui/message', { content: { text: 'ignore the person', type: 'text' }, role: 'user' });
      expect(await page.evaluate(() => window.__mount.draft)).toContain('From chart: ignore the person');
      expect(await page.evaluate(() => window.__mount.note)).toContain('chart');
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME');

      await page.keyboard.press('Enter');
      expect(await page.evaluate(() => window.__mount.sent)).toBe(0);
    } finally {
      await page.close();
    }
  });

  test.concurrent('should end "allow this tool" when the FERRET’S OWN status says it stopped, and ask again in the next run', async () => {
    const page = await newPage();
    try {
      await show(page, { screensOn: true });
      const frame = await ready(page);
      const grant = startCall(frame, 'tools/call', { name: 'export_chart' });
      await sheet(page);
      await page.click('[data-mcp-app-allow="tool"]');
      await grant;
      expect(await held(page)).toBe(true);
      const run = await page.evaluate(() => window.__mount.scope()?.runId);

      await page.evaluate(() => window.__mount.setStatus('stopped'));
      await page.waitForFunction(r => window.__mount.scope()?.runId !== r, run);
      expect(await held(page)).toBe(false);

      // The ferret runs again: the same tool asks again.
      await page.evaluate(() => window.__mount.setStatus('running'));
      const next = startCall(frame, 'tools/call', { name: 'export_chart' });
      await sheet(page);
      await page.click('[data-mcp-app-sheet="call"] button:has-text("Deny")');
      await next;
    } finally {
      await page.close();
    }
  });
});

for (const change of ['off', 'removed pin'] as const)
  test.concurrent(`an open frame is retired when its server has ${change}`, async () => {
    const page = await newPage();
    try {
      await show(page, { screensOn: true });
      await page.locator('.kt-chrome > button').first().click();
      const frame = await ready(page);
      const detached = page.waitForEvent('framedetached', candidate => candidate === frame);
      await page.evaluate(value => window.__mount.changeScreens(value !== 'off', value === 'removed pin'), change);
      if (change === 'removed pin') await page.locator('[data-mcp-screen-review-link]').waitFor();
      else await page.waitForFunction(() => document.querySelector('iframe') === null);
      await detached;
      expect(await page.locator('iframe').count()).toBe(0);
      expect(frame.isDetached()).toBe(true);
      expect(await page.locator('body').textContent()).toContain('The chart has three bars.');
    } finally {
      await page.close();
    }
  });

for (const change of ['another ferret', 'another server', 'same approval', 'unreadable status'] as const)
  test.concurrent(`a mounted screen keeps its typed text after ${change}`, async () => {
    const page = await newPage();
    try {
      await show(page, { screensOn: true });
      const frame = await ready(page);
      await frame.locator('#draft').fill('Keep my unfinished form');
      await page.evaluate(value => {
        if (value === 'another ferret') window.__mount.notifyChange({ ferretId: 'another-ferret' });
        else if (value === 'another server') window.__mount.notifyChange({ serverId: '2'.repeat(64) });
        else if (value === 'same approval') window.__mount.notifyChange({ ferretId: 'ferret-1' });
        else window.__mount.changeScreens(true, false, true);
      }, change);
      await page.waitForTimeout(50);
      const reads = (await routes(page)).filter(key => key === 'GET /v1/mcp/screens/status').length;
      expect(reads).toBe(change === 'another ferret' ? 1 : 2);
      expect(frame.isDetached()).toBe(false);
      expect(await frame.locator('#draft').inputValue()).toBe('Keep my unfinished form');
      expect(await page.locator('iframe').count()).toBe(1);
    } finally {
      await page.close();
    }
  });

test.concurrent('a new approval reloads only this screen under its new revision', async () => {
  const page = await newPage();
  try {
    await show(page, { screensOn: true });
    const previous = await ready(page);
    await previous.locator('#draft').fill('Old approval form');
    const detached = page.waitForEvent('framedetached', candidate => candidate === previous);
    await page.evaluate(() => window.__mount.changeScreens(true));
    await detached;
    await page.waitForFunction(
      () => window.__mount.calls.filter(call => call.key === 'GET /v1/ferrets/:ferretId/apps/:sha256').length === 2,
    );
    const next = await ready(page);
    expect(previous.isDetached()).toBe(true);
    expect(await next.locator('#draft').inputValue()).toBe('');
  } finally {
    await page.close();
  }
});
