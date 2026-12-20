import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildHandle } from '@ferretry/kernel/contract';
import type { BrowserAutomation } from '../../../daemon/pages/automation.ts';
import { CAPTURE_WITHHELD_TITLE } from '../../../daemon/pages/page-acts.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { BrowserProfileStore } from '../../../daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../../daemon/worker/launcher.ts';
import { waitFor } from '../../support/wait-for.ts';
import { unprovenListenerProver } from '../../support/listener-prover.ts';
import { launcherPorts, REAL_WORKER } from '../../support/process-workers.ts';

/**
 * THE CLOSE GATE OVER A REAL CHROME AND A REAL WORKER PROCESS: what Chrome itself does when the worker that drives it dies, when an
 * open fails half way and when every tab is closed. Which protections count is `../../unit/pages/close-gate.test.ts`'s.
 */
async function withBrowser(
  work: (live: {
    service: BrowserSessionService;
    driver: () => BrowserAutomation;
    expireIdle: () => Promise<void>;
    crashWorker: (index: number) => void;
    workersStarted: () => number;
    /** Whether the Chrome that was started first still runs. */
    chromeAlive: () => boolean;
  }) => Promise<void>,
): Promise<void> {
  const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (chrome === null) throw new Error('Chrome is unavailable');
  const root = await mkdtemp(join(tmpdir(), 'ferretry-r10-close-review-'));
  const workers = REAL_WORKER();
  let chromeChild: ChildHandle | undefined;
  let chromeGone = false;
  const launcher = new NodeSessionBrowserLauncher(
    new BrowserProfileStore(root),
    workers.start,
    launcherPorts({
      misbehave: () => child => {
        if (chromeChild === undefined) void child.exited.then(() => (chromeGone = true));
        chromeChild ??= child;
        return {};
      },
    }),
    { FY_CHROME_BIN: chrome, PATH: process.env.PATH, HOME: process.env.HOME },
    undefined,
    { stageDirectory: join(root, 'stage'), listenerProver: unprovenListenerProver() },
  );
  let driver: BrowserAutomation | undefined;
  let idle: (() => void) | undefined;
  const service = new BrowserSessionService(
    { get: async () => ({}) },
    { launch: async (...args) => (driver = await launcher.launch(...args)) },
    () => Date.now(),
    {
      timeoutMs: 900_000,
      after: (_, action) => {
        idle = action;
        return {
          cancel: () => {
            if (idle === action) idle = undefined;
          },
        };
      },
    },
  );
  try {
    await work({
      service,
      driver: () => {
        if (driver === undefined) throw new Error('Chrome has not launched');
        return driver;
      },
      crashWorker: index => workers.crash(index),
      workersStarted: () => workers.started(),
      chromeAlive: () => chromeChild !== undefined && !chromeGone,
      expireIdle: async () => {
        const action = idle;
        idle = undefined;
        if (action === undefined) throw new Error('No idle timer');
        action();
        const deadline = Date.now() + 3000;
        while (idle === undefined && service.overview().state === 'running' && Date.now() < deadline) {
          await Bun.sleep(10);
        }
      },
    });
  } finally {
    await service.closeAll();
    await rm(root, { recursive: true, force: true });
  }
}

/** A page that keeps what it was told, so a reattach that reloaded it would show. */
const SITE = `<!doctype html><title>kept</title><input id="box"><p id="said">nothing</p>
<script>box.oninput = () => (said.textContent = 'said ' + box.value)</script>`;

async function withSite(work: (url: string) => Promise<void>): Promise<void> {
  const site = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(SITE, { headers: { 'content-type': 'text/html' } }),
  });
  try {
    await work(site.url.href);
  } finally {
    site.stop(true);
  }
}

test('a Chrome a person used outlives its worker: the same pages, under the same ids, driven by another one', async () => {
  await withSite(async url => {
    await withBrowser(async ({ service, crashWorker, workersStarted, chromeAlive, expireIdle }) => {
      const app = await service.openPage('agent', 'app', { url, person: true });
      const other = await service.openPage('other', 'other', { url });
      await service.actOnPage('agent', 'app', { action: 'type', selector: '#box', text: 'before' });
      const frames: string[] = [];
      let ended = 0;
      await service.attachViewer(
        'agent',
        frame => void frames.push(frame.pageId),
        () => {
          ended += 1;
        },
        'admin',
      );

      crashWorker(0);
      await waitFor(() => workersStarted() === 2, 'another worker to be started');
      frames.length = 0;
      await waitFor(() => frames.length > 0, 'the screen to go on');

      expect(chromeAlive()).toBe(true);
      expect(ended).toBe(0);
      expect(service.overview().state).toBe('running');
      expect(service.ownsId('agent', app.id)).toBe(true);
      expect(service.ownsId('other', other.id)).toBe(true);
      const read = await service.actOnPage('agent', 'app', { action: 'read' });
      expect(JSON.stringify(read)).toContain('said before');
      // A page opened now never takes an id one of the dead worker's had.
      const next = await service.openPage('agent', 'next', { url });
      expect([app.id, other.id]).not.toContain(next.id);

      // The ferrets' ends and the idle clock close nothing either.
      await service.endSession('agent');
      await service.endSession('other');
      await expireIdle();
      expect(chromeAlive()).toBe(true);
      expect(service.overview().state).toBe('running');
    });
  });
}, 60_000);

test('a secret typed before the worker died is shown by nothing after it, though its page is still open', async () => {
  await withSite(async url => {
    await withBrowser(async ({ service, driver, crashWorker, workersStarted }) => {
      const app = await service.openPage('agent', 'app', { url, person: true });
      const secret = 'correct-horse-battery';
      const typed = await service.inputOnPage('agent', 'app', async (fields, pageId) => {
        const seen = await fields.inputObserve(pageId, [{ id: 'box', target: { kind: 'selector', selector: '#box' } }]);
        if (!seen.ok) throw new Error(`the field was not seen: ${seen.missing}`);
        return await fields.inputType(pageId, seen.facts, [{ field: 'box', text: secret }], false);
      });
      expect(typed).toBe('typed');

      crashWorker(0);
      await waitFor(() => workersStarted() === 2, 'another worker to be started');
      await service.status('agent');

      expect(service.ownsId('agent', app.id)).toBe(true);
      const tries = [
        () => service.actOnPage('agent', 'app', { action: 'read' }),
        () => service.actOnPage('agent', 'app', { action: 'screenshot' }),
        () => service.scriptOnPage('agent', 'app', { source: 'document.body.innerText' } as never),
        () => service.filesOnPage('agent', 'app', { action: 'pdf' }),
        () => driver().location(app.id),
      ];
      for (const attempt of tries) {
        const answer = await attempt().then(
          value => JSON.stringify(value),
          (error: unknown) => String(error),
        );
        expect(answer).toMatch(/withheld/u);
        expect(answer).not.toContain(secret);
      }
    });
  });
}, 60_000);

test('a Chrome only ferrets used is closed when its worker dies, and the next need starts a fresh one', async () => {
  await withBrowser(async ({ service, crashWorker, chromeAlive }) => {
    await service.openPage('agent', 'app');
    crashWorker(0);
    await waitFor(() => service.overview().state === 'stopped', 'the browser to be reclaimed');
    expect(chromeAlive()).toBe(false);
    expect((await service.openPage('agent', 'again')).name).toBe('again');
  });
}, 60_000);

test('an open its worker died in is its ferret’s, so the browser is reclaimed; one a person used keeps it under its id', async () => {
  for (const person of [false, true]) {
    const asked = Promise.withResolvers<void>();
    // Half an answer: the page has an address and has not reached DOMContentLoaded when its worker dies.
    const site = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      idleTimeout: 0,
      fetch: () => {
        asked.resolve();
        const half = new ReadableStream<Uint8Array>({
          start: body => body.enqueue(new TextEncoder().encode('<!doctype html><title>half</title><p>half')),
        });
        return new Response(half, { headers: { 'content-type': 'text/html' } });
      },
    });
    try {
      await withBrowser(async ({ service, crashWorker, workersStarted, chromeAlive, driver, expireIdle }) => {
        await service.openPage('agent', 'app', { person });
        const opening = service.openPage('agent', 'slow', { url: site.url.href }).then(
          () => 'opened',
          () => 'failed',
        );
        await asked.promise;
        await waitFor(
          async () => (await driver().location()).pages.some(page => page.url === site.url.href),
          'the page to be on its way',
        );

        crashWorker(0);
        expect(await opening).toBe('failed');

        if (!person) {
          await waitFor(() => service.overview().state === 'stopped', 'the browser to be reclaimed');
          expect(chromeAlive()).toBe(false);
          return;
        }
        await waitFor(() => workersStarted() === 2, 'another worker to be started');
        await service.status('agent');
        const { pages } = await driver().location();
        // The half-open tab is the ferret's too: every page but Chrome's own first one is.
        expect(pages.filter(page => page.url === site.url.href)).toHaveLength(1);
        expect(pages.filter(page => !service.ownsId('agent', page.id)).map(page => page.url)).toEqual(['about:blank']);
        await service.endSession('agent');
        await expireIdle();
        expect(chromeAlive()).toBe(true);
      });
    } finally {
      await site.stop(true);
    }
  }
}, 90_000);

test('a tab nobody knows, found after a worker died, keeps the browser', async () => {
  await withSite(async url => {
    await withBrowser(async ({ service, crashWorker, workersStarted, chromeAlive, driver, expireIdle }) => {
      // Opened behind the daemon's back: neither asked for nor owned.
      await service.openPage('agent', 'app');
      await driver().navigate((await driver().newPage({})).actedPageId, url);

      crashWorker(0);
      await waitFor(() => workersStarted() === 2, 'another worker to be started');
      await service.status('agent');
      await service.endSession('agent');
      await expireIdle();

      expect(chromeAlive()).toBe(true);
      expect(service.overview().state).toBe('running');
    });
  });
}, 60_000);

test('an unowned content tab whose capture is withheld, found after an open lost its reply, keeps the browser', async () => {
  await withSite(async url => {
    await withBrowser(async ({ service, chromeAlive, driver, expireIdle }) => {
      await service.openPage('agent', 'app');
      const { newPage, location } = driver();
      // The worker withholds every capture and reports each page as a blank one; the reply to the open is lost.
      driver().location = async (...args) => {
        const listed = await location.apply(driver(), args);
        return {
          ...listed,
          pages: listed.pages.map(page => ({ ...page, url: 'about:blank', title: CAPTURE_WITHHELD_TITLE })),
        };
      };
      driver().newPage = async (...args) => {
        // Chrome made the tab and it came to show content, but the daemon was never told which tab it was.
        const made = await newPage.apply(driver(), args);
        await driver().navigate(made.actedPageId, url);
        throw new Error('the reply to the open was lost');
      };
      await service.openPage('agent', 'late').catch(() => undefined);
      await service.status('agent').catch(() => undefined);
      await service.endSession('agent');
      await expireIdle();

      expect(chromeAlive()).toBe(true);
      expect(service.overview().state).toBe('running');
    });
  });
}, 60_000);

test('a page opened after a takeover takes no id the dead worker issued, its throwaway tabs included', async () => {
  await withBrowser(async ({ service, driver, crashWorker, workersStarted }) => {
    const app = await service.openPage('agent', 'app', { person: true });
    const issued = new Set([app.id]);
    for (let tab = 0; tab < 5; tab += 1)
      issued.add((await service.openPage('agent', `private${tab}`, { incognito: true })).id);
    const startup = (await driver().location()).pages.map(page => page.id);
    for (const id of startup) issued.add(id);

    crashWorker(0);
    await waitFor(() => workersStarted() === 2, 'another worker to be started');

    const after = await service.openPage('other', 'next', { incognito: true });
    expect(issued.has(after.id)).toBe(false);
    expect(service.ownsId('other', after.id)).toBe(true);
    expect(service.ownsId('agent', after.id)).toBe(false);
    expect(service.ownsId('agent', app.id)).toBe(true);
  });
}, 60_000);

test('an open that fails leaves no tab, so the ferret’s end reclaims the browser (J-0130)', async () => {
  await withBrowser(async ({ service, driver, chromeAlive }) => {
    const app = await service.openPage('agent', 'app');
    const site = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('unused') });
    const url = site.url.href;
    site.stop(true);
    const before = (await driver().location()).pages.map(page => page.id);

    await expect(service.openPage('agent', 'failed', { url })).rejects.toThrow('browser action failed');

    expect((await driver().location()).pages.map(page => page.id)).toEqual(before);
    expect(service.ownsId('agent', app.id)).toBe(true);
    await service.endSession('agent');
    expect(service.overview().state).toBe('stopped');
    expect(chromeAlive()).toBe(false);
  });
}, 60_000);

test('an only open that fails closes the empty browser', async () => {
  await withBrowser(async ({ service }) => {
    const site = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('unused') });
    const url = site.url.href;
    site.stop(true);
    await expect(service.openPage('agent', 'failed', { url })).rejects.toThrow('browser action failed');
    await waitFor(() => service.overview().state === 'stopped', 'the empty browser to be reclaimed');
  });
}, 60_000);

test('closing every tab, Chrome’s own first one included, opens none in their place and the browser is reclaimed', async () => {
  await withBrowser(async ({ service, driver, chromeAlive }) => {
    const app = await service.openPage('agent', 'app');
    const startup = (await driver().location()).pages.find(page => page.id !== app.id);
    if (startup === undefined) throw new Error('Missing startup tab');
    await driver().closePage(startup.id);

    await service.closePage('agent', app.id);

    await waitFor(() => service.overview().state === 'stopped', 'the empty browser to be reclaimed');
    expect(chromeAlive()).toBe(false);
  });
}, 60_000);

test('a browser a person used stays with every tab closed, and a page can be opened in it again', async () => {
  await withBrowser(async ({ service, driver, chromeAlive, expireIdle }) => {
    const app = await service.openPage('agent', 'app', { person: true });
    const startup = (await driver().location()).pages.find(page => page.id !== app.id);
    if (startup === undefined) throw new Error('Missing startup tab');
    await driver().closePage(startup.id);
    await service.closePage('agent', app.id);
    await expireIdle();

    expect((await driver().location()).pages).toEqual([]);
    expect(chromeAlive()).toBe(true);
    expect((await service.status('agent')).pages).toEqual([]);
    expect((await service.openPage('agent', 'again')).name).toBe('again');
  });
}, 60_000);

test('after a worker restart withholds capture, Chrome’s own blank startup tab does not keep the browser (J-0130)', async () => {
  const site = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () =>
      new Response('<!doctype html><title>login</title><input id="secret" type="password">', {
        headers: { 'content-type': 'text/html' },
      }),
  });
  try {
    await withBrowser(async ({ service, crashWorker, workersStarted, chromeAlive, driver, expireIdle }) => {
      const app = await service.openPage('agent', 'app', { url: site.url.href });
      const startup = (await driver().location()).pages.filter(page => page.id !== app.id);
      expect(startup.map(page => page.url)).toEqual(['about:blank']);
      // A secret typed through the agent's own path: the replacement worker cannot mask it, so it withholds this context.
      await service.actOnPage('agent', 'app', { action: 'type', selector: '#secret', text: 'hunter2-fixture' });
      // Somebody is watching, so the browser outlives the worker (a screen protects it for now, not for good).
      const screen = await service.attachViewer(
        'agent',
        () => undefined,
        () => undefined,
        'admin',
      );

      crashWorker(0);
      await waitFor(() => workersStarted() === 2, 'another worker to be started');
      await service.status('agent');
      const { pages } = await driver().location();
      expect(pages.map(page => page.id).sort()).toEqual([app.id, ...startup.map(page => page.id)].sort());
      expect(pages.map(page => page.title)).toEqual(pages.map(() => CAPTURE_WITHHELD_TITLE));
      expect(chromeAlive()).toBe(true);

      screen.detach();
      await service.endSession('agent');
      await expireIdle();

      await waitFor(() => service.overview().state === 'stopped', 'the browser only a ferret used to be reclaimed');
      expect(chromeAlive()).toBe(false);
    });
  } finally {
    site.stop(true);
  }
}, 90_000);
