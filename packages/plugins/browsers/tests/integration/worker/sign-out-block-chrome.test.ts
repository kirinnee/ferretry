import { it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { BrowserProfileStore } from '../../../daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../../daemon/worker/launcher.ts';
import { unprovenListenerProver } from '../../support/listener-prover.ts';
import { launcherPorts, REAL_WORKER } from '../../support/process-workers.ts';

it('refuses a known sign-out address in a ferret page, in Chrome, and lets another address on the same site through', async () => {
  // Arrange — a real Chrome and worker, and a local page that links to a sign-out and to a harmless address.
  const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (chrome === null) throw new Error('this test needs a real Chrome on PATH');
  const root = await mkdtemp(join(tmpdir(), 'ferretry-sign-out-block-'));
  const site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () =>
      new Response(
        `<script>
          const tries = (address) => fetch(address, { mode: 'no-cors' }).then(() => 'went', () => 'failed');
          tries('https://github.com/logout');
          tries('https://github.com/ferretry-sign-out-control');
        </script>`,
        { headers: { 'content-type': 'text/html' } },
      ),
  });
  const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const port = probe.port as number;
  probe.stop(true);
  const workers = REAL_WORKER();
  const service = new BrowserSessionService(
    { get: async () => ({}) },
    new NodeSessionBrowserLauncher(
      new BrowserProfileStore(root),
      workers.start,
      launcherPorts(),
      { FY_CHROME_BIN: chrome, PATH: process.env.PATH, HOME: process.env.HOME },
      undefined,
      { cdpPort: async () => port, listenerProver: unprovenListenerProver() },
    ),
    () => Date.now(),
  );
  try {
    // Act — the page's own script asks for both addresses; the ferret also navigates straight to the sign-out.
    const page = await service.openPage('s1', 'one', { url: String(site.url) });
    await new Promise(resolve => setTimeout(resolve, 2500));
    const log = JSON.stringify(await service.lifecycleOnPage('s1', page.id, { op: 'network', action: 'list' }));
    const navigated = await service
      .actOnPage('s1', page.id, { action: 'navigate', url: 'https://github.com/logout' })
      .then(
        () => 'allowed',
        (error: Error) => error.message,
      );

    // Assert — DevTools failed the sign-out itself (the "inspector" failure, with no network trip), while the control address
    // on the same site was let go out (it fails only because this test machine has no network: a different failure).
    should(log).match(/failed \(inspector\) fetch - \d+ms https:\/\/github.com\/logout/u);
    should(log).not.match(/failed \(inspector\)[^\\]*ferretry-sign-out-control/u);
    should(navigated).containEql('ferrets may not sign out');
  } finally {
    await service.closeAll();
    site.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
