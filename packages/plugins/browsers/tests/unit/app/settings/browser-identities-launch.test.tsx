import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, must } from '@ferretry/app/testing';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { ferret, type TestHost, testHost } from '@ferretry/kernel/testing';
import { BrowserTab } from '../../../../app/features/settings/browser-tab.tsx';
import daemon, { buildBrowsers } from '../../../../daemon/index.ts';
import { recordingClient } from '../../../support/app/client.ts';
import { Tabs } from '../../../support/tabs.ts';

const FERRETS = { get: async (id: string) => (id === 'f1' ? { name: id } : undefined) };
const IDENTITIES = 'GET /v1/browser/identities';

/** Synthetic: one identity with no saved proxy, launched by a ferret whose launch the test holds and then rejects. */
async function world() {
  let reject: (why: Error) => void = () => undefined;
  let entered: () => void = () => undefined;
  const until = new Promise<void>((_, fail) => {
    reject = fail;
  });
  const launching = new Promise<void>(resolve => {
    entered = resolve;
  });
  const half = implementDaemon(daemon.manifest, {
    build: ctx =>
      buildBrowsers(ctx, {
        launcher: {
          launch: async (_viewport, identity) => {
            entered();
            await until;
            const tabs = new Tabs();
            tabs.idSuffix = `-${identity ?? 'agent'}`;
            return tabs.automation;
          },
        },
      }),
  });
  const gate = new StandInAdmission(request =>
    request.arrival.kind === 'local' && request.arrival.privileged ? ferretStanding('f1' as FerretId) : ownerStanding(),
  );
  const host = await testHost({
    plugins: [half],
    uses: { ferrets: FERRETS, agentControl: { allows: async () => true } },
    fakes: { vault: new FakeVault(), gate: new FakeGate() },
    gate,
    secrets: [],
    config: { 'browsers.yaml': { identities: { docs: {} } } },
  });
  return { host, launching, reject: (why: string) => reject(new Error(why)) };
}

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

/**
 * Says when the page's identity read has been ANSWERED by the daemon. The read goes through the daemon's real route, which
 * crosses real I/O, so a fixed number of microtask turns can finish before the answer lands (slower under load): the test
 * waits for the answer itself instead.
 */
const answeredReads = () => {
  let waiting: (() => void)[] = [];
  return {
    /** Resolves when the next read finishes (answered or failed), whichever way. */
    next: (): Promise<void> => new Promise(resolve => void waiting.push(resolve)),
    done: (): void => {
      const now = waiting;
      waiting = [];
      for (const resolve of now) resolve();
    },
  };
};

/**
 * Takes over `setInterval` so the section's "read again while a row is starting" poll is cranked by the test, not
 * waited for on the wall clock. `fire()` runs every interval the page still holds (one it cleared is gone).
 */
const heldIntervals = () => {
  const real = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
  const live = new Map<number, () => void>();
  let next = 1;
  globalThis.setInterval = ((run: () => void) => {
    const id = next++;
    live.set(id, run);
    return id;
  }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((id: number) => {
    live.delete(id);
  }) as unknown as typeof clearInterval;
  return {
    live: (): number => live.size,
    fire: (): void => {
      for (const run of [...live.values()]) run();
    },
    release: (): void => {
      globalThis.setInterval = real.setInterval;
      globalThis.clearInterval = real.clearInterval;
    },
  };
};

describe('Settings › Browser › Identities with the daemon’s real identity route', () => {
  let host: TestHost | undefined;
  let intervals: ReturnType<typeof heldIntervals> | undefined;
  afterEach(async () => {
    intervals?.release();
    intervals = undefined;
    await host?.stop();
    host = undefined;
  });

  it('a mounted row leaves Starting when the paused launch is rejected, with no reload', async () => {
    // Arrange: a launch is in progress; the tab is mounted on the daemon's real answers.
    const built = await world();
    const real = built.host;
    host = real;
    const opening = real.tool('browser_open', { name: 'direct', identity: 'docs' }, { as: ferret('f1') });
    const settled = opening.then(
      () => undefined,
      () => undefined,
    );
    await built.launching;
    const reads = answeredReads();
    const recorded = recordingClient(async route => {
      if (route === IDENTITIES) {
        try {
          return JSON.parse((await real.request('GET', '/v1/browser/identities')).body as string);
        } finally {
          reads.done();
        }
      }
      if (route === 'GET /v1/config/file')
        return { path: 'browsers.yaml', exists: true, text: 'identities:\n  docs: {}\n', etag: 'etag-1', state: 'ok' };
      if (route === 'GET /v1/config/status') return { directory: '/x', files: [], issues: [], pending: [] };
      if (route === 'GET /v1/browser/state') return { state: 'running' };
      if (route === 'GET /v1/grants')
        return { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] };
      if (route === 'GET /v1/secrets') return { health: 'ready', secrets: [] };
      return new Error(`no route ${route}`);
    });
    ensureDom(); // the DOM replaces the timer globals when it registers: take the interval over after that
    intervals = heldIntervals();
    const firstRead = reads.next();
    const view = await mount(<BrowserTab client={recorded.client} />);
    await firstRead; // the section's first read, answered by the daemon; only then can the row be drawn
    await settle();
    const row = (): Element | null => view.container.querySelector('[data-browser-identity="docs"]');
    expect(must(row(), 'the docs row').textContent).toContain('Starting…');

    // Act: the launch fails on the daemon.
    built.reject('chrome would not start');
    await settled;
    await settle();
    // The page reads again on its own interval while a row starts: crank it, bounded by turns and never by time.
    expect(intervals.live()).toBe(1);
    // Each crank waits for the daemon's answer to that read (the page's own signal), then lets the page render it.
    for (let turn = 0; turn < 20 && (row()?.textContent ?? '').includes('Starting…'); turn += 1) {
      const answered = reads.next();
      await interact(async () => intervals?.fire());
      await answered;
      await settle();
    }

    // Assert: the row is stopped, not stuck on Starting, and has no Stop button.
    const said = row()?.textContent ?? '';
    expect(said).not.toContain('Starting…');
    expect(said).toContain('Stopped');
    expect(row()?.querySelector('[data-browser-identity-stop]')).toBeNull();
    await view.unmount();
  });
});
