import { afterEach, describe, expect, test } from 'bun:test';
import type { ChildHandle } from '@ferretry/kernel/contract';
import type { RemoteProcess } from '@ferretry/plugin-remotes/contract';
import { BrowserControlError } from '../../../daemon/worker/control/index.ts';
import { type MachineState, NodeSessionBrowserLauncher } from '../../../daemon/worker/launcher.ts';
import { launcherPorts, processWorkers } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';

/**
 * A REMOTE BROWSER, END TO END ON THIS MACHINE'S SEAMS: the launcher's remote branch, the real worker client and the scripted worker
 * PROCESS standing where the program on the far machine will be, joined by the channel's shape (text in, text out, an end, a
 * stop). Nothing is spawned for Chrome here and no profile is leased: the far machine owns both.
 */
const FAR = processWorkers(new URL('./fixtures/fake-worker.mjs', import.meta.url));
const VIEWPORT = { width: 800, height: 600 } as const;
const children: ChildHandle[] = [];

/** The far end's process as a remote process: its stdout out, its stdin in, a stop that ends it, an end that says why. */
function asRemote(child: ChildHandle, machine: string): RemoteProcess {
  return {
    output: child.stdout,
    write: text => child.write(text),
    close: () => child.kill('SIGTERM'),
    ended: child.exited.then(code => ({ code, sentence: `The process on "${machine}" ended.` })),
  };
}

function launcher(state: () => MachineState) {
  const opened: string[] = [];
  const instance = new NodeSessionBrowserLauncher(
    { acquire: async () => Promise.reject(new Error('a remote launch must not lease a profile here')) } as never,
    () => Promise.reject(new Error('a remote launch must not start a worker here')) as never,
    launcherPorts({ clock: wallClock() }),
    { PATH: process.env.PATH },
    undefined,
    {
      machine: () => 'mac-mini',
      machineState: state,
      listenerProver: { prove: async () => ({ kind: 'absent' }), holder: async () => undefined },
      shutdownTimeoutMs: 500,
      remote: async (machine, launch) => {
        opened.push(launch);
        const child = FAR.start(['ready'], { PATH: process.env.PATH ?? '' });
        children.push(child);
        return { ok: true, process: asRemote(child, machine) };
      },
    },
  );
  return { instance, opened };
}

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

describe('a browser on a worker machine', () => {
  test('opens a page, takes its picture and closes, all over the far end’s own worker', async () => {
    const { instance, opened } = launcher(() => 'online');
    const browser = await instance.launch(VIEWPORT, 'work');
    expect(JSON.parse(opened[0] ?? '{}')).toMatchObject({
      v: 2,
      proxy: null,
      identity: 'work',
      viewport: VIEWPORT,
      mode: 'headless',
    });

    const page = await browser.newPage({ url: 'https://example.test/' });
    expect(page.actedPageId).toBe('p1');
    const picture = await browser.screenshot('p1');
    expect(picture.screenshotBase64).toBe('AAAA');
    expect(picture.screenshotFormat).toBe('png');

    await browser.close();
    expect(children[0]?.pid).toBeGreaterThan(0);
    expect(await children[0]?.exited).not.toBeUndefined();
  });

  test('the machine going offline mid-session ends the browser with a sentence; a new launch refuses, and nothing runs here', async () => {
    let state: MachineState = 'online';
    const { instance } = launcher(() => state);
    const browser = await instance.launch(VIEWPORT, 'work');
    await browser.newPage({});

    children[0]?.kill('SIGKILL');
    state = 'offline';
    await browser.unexpectedExit;
    const failure = await browser.screenshot('p1').catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(Error);

    const again = await instance.launch(VIEWPORT, 'work').catch((caught: unknown) => caught);
    expect(again).toBeInstanceOf(BrowserControlError);
    expect((again as Error).message).toContain('"mac-mini", which is offline');
  });
});
