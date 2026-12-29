import { it } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { EndedBrowsers } from '../../../daemon/pages/ended.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { BrowserProfileStore } from '../../../daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../../daemon/worker/launcher.ts';
import { unprovenListenerProver } from '../../support/listener-prover.ts';
import { launcherPorts, REAL_WORKER } from '../../support/process-workers.ts';
import { waitFor } from '../../support/wait-for.ts';
import { numberGoesTheWholeWay, wholeWaySite } from '../../support/whole-way.tsx';
import { tiedSpawn } from '../../../daemon/worker/tied-command.ts';

/** Whether a process answers signal 0 and is no zombie. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return !/^Z/u.test(
      Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(pid)])
        .stdout.toString()
        .trim(),
    );
  } catch {
    return false;
  }
};

/** Whether the watcher the kernel keeps beside a tied child still runs for `pid`. */
const watched = (pid: number): boolean =>
  Bun.spawnSync(['ps', '-A', '-ww', '-o', 'args='])
    .stdout.toString()
    .includes(`tied-watch ${String(pid)} `);

/**
 * A FERRET THAT ENDED LEAVES NO CHROME RUNNING, over a real Chrome, a real worker and the real launcher: the ferret is removed
 * (an end), its page closes and the Chrome with it; a page a person holds keeps it until they leave; and the profile folder, the
 * thing a signed-in identity is made of, is still on disk for the next ferret.
 */
it('closes a removed ferret’s browser, keeps a held page until it is let go, and leaves the profile on disk', async () => {
  const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (chrome === null) throw new Error('this test needs a real Chrome on PATH');
  const root = await mkdtemp(join(tmpdir(), 'ferretry-ended-ferret-'));
  const way = wholeWaySite('<p>ended ferret</p>');
  const site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: way.answer,
  });
  const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const port = probe.port as number;
  probe.stop(true);
  const workers = REAL_WORKER();
  const store = new BrowserProfileStore(root);
  // The launcher's ports as the daemon binds them: every long-lived child it starts is tied to this process.
  const ports = launcherPorts();
  const service = new BrowserSessionService(
    { get: async () => ({}) },
    new NodeSessionBrowserLauncher(
      store,
      workers.start,
      { ...ports, spawn: tiedSpawn(ports.spawn) },
      { FY_CHROME_BIN: chrome, PATH: process.env.PATH, HOME: process.env.HOME },
      undefined,
      { cdpPort: async () => port, listenerProver: unprovenListenerProver() },
    ),
    () => Date.now(),
  );
  let held = true;
  const watchers: EndedBrowsers[] = [];
  const endedBrowsers = (): EndedBrowsers => {
    const made = new EndedBrowsers({
      release: async ferret => await service.releaseSession(ferret, undefined, async () => held),
      stateOf: async () => 'stopped',
      after: (ms, action) => {
        const timer = setTimeout(action, Math.min(ms, 200));
        return () => clearTimeout(timer);
      },
    });
    watchers.push(made);
    return made;
  };
  const ended = endedBrowsers();
  const chromePid = async (): Promise<number> =>
    (JSON.parse(await readFile(store.paths('agent').leaseFile, 'utf8')) as { chromePid: number }).chromePid;
  try {
    await service.openPage('f1', 'one', { url: `${site.url}one` });
    const pid = await chromePid();
    should(alive(pid)).be.true();
    should(watched(pid)).be.true();

    // While a whole browser runs here anyway: what a person sees and types through all of it (its own comment says what).
    await numberGoesTheWholeWay(service, String(site.url), way.typed);

    // A ferret that is idle, or one that is being replaced, is not an end: nothing closes.
    ended.changed({ ferret: 'f1', state: 'idle', change: 'state' } as never);
    ended.changed({ ferret: 'f1', state: 'stopped', change: 'stopped', replacing: true } as never);
    await Bun.sleep(600);
    should(alive(pid)).be.true();

    // The ferret is removed while a person holds its page: the page, and so the Chrome, stay.
    ended.changed({ ferret: 'f1', state: 'stopped', change: 'removed' } as never);
    await Bun.sleep(600);
    should(alive(pid)).be.true();
    should((await service.status('f1')).pages).have.length(1);

    // The person lets go: the next look closes the page, and the last page takes the running Chrome with it.
    held = false;
    await waitFor(() => !alive(pid), 'the ended ferret’s Chrome to end');
    await waitFor(() => !alive(pid), 'the ended ferret’s Chrome to end');
    await waitFor(() => service.overview().state === 'stopped', 'the browser to be reported stopped');
    // The watcher the tie keeps beside that Chrome leaves with it.
    await waitFor(() => !watched(pid), 'the watcher of the ended Chrome to leave');

    // Signed-in state survives: the profile folder is still on disk, and the next ferret opens the same identity.
    should(existsSync(store.paths('agent').profile)).be.true();
    const again = await service.openPage('f2', 'again', { url: `${site.url}two` });
    should(await service.profileOf('f2', again.id)).equal('agent');
  } finally {
    for (const each of watchers) each.stop();
    await service.closeAll();
    site.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
