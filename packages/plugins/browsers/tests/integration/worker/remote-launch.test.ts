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
      v: 1,
      identity: 'work',
      viewport: VIEWPORT,
      mode: 'headless',
    });

    const page = await browser.newPage({});
    expect(page.actedPageId).toBe('p1');
    const picture = await browser.screenshot('p1');
    expect(picture.screenshotBase64).toBe('AAAA');
    expect(picture.screenshotFormat).toBe('png');

    await browser.close();
    expect(children[0]?.pid).toBeGreaterThan(0);
    expect(await children[0]?.exited).not.toBeUndefined();
  });

  test('the far worker dying ends nothing here: its owner is told, and the same browser goes on once the machine has another', async () => {
    const asked: string[] = [];
    const encoder = new TextEncoder();
    let say: (...records: readonly unknown[]) => void = () => undefined;
    let settle: (end: { code: number; sentence: string }) => void = () => undefined;
    let closes = 0;
    const process: RemoteProcess = {
      output: new ReadableStream<Uint8Array>({
        start: controller => {
          say = (...records) =>
            controller.enqueue(encoder.encode(records.map(record => `${JSON.stringify(record)}\n`).join('')));
          say({ type: 'ready' });
        },
      }),
      write: text => void asked.push(text),
      close: () => {
        closes += 1;
        settle({ code: 0, sentence: 'stopped' });
      },
      ended: new Promise(resolve => {
        settle = resolve;
      }),
    };
    const instance = new NodeSessionBrowserLauncher(
      {} as never,
      (() => undefined) as never,
      launcherPorts({ clock: wallClock() }),
      {},
      undefined,
      {
        machine: () => 'mac-mini',
        machineState: () => 'online',
        listenerProver: { prove: async () => ({ kind: 'absent' }), holder: async () => undefined },
        shutdownTimeoutMs: 100,
        remote: async () => ({ ok: true, process }),
      },
    );
    const browser = await instance.launch(VIEWPORT, 'work');
    let lost = 0;
    browser.onWorkerLost?.(() => {
      lost += 1;
    });
    say({ type: 'page-target', pageId: 'work-pg-1', targetId: 'T1' });
    const waiting = browser.read('work-pg-1').catch((error: unknown) => String(error));
    say({ type: 'worker-lost' });

    expect(await waiting).toContain('browser worker exited');
    expect(lost).toBe(1);
    expect(closes).toBe(0);
    expect(await browser.location().catch((error: unknown) => String(error))).toContain('browser worker is closed');

    // One that dies as it starts is an answer, not a wait; the next one takes over.
    const failed = browser.reattach?.().catch((error: unknown) => String(error));
    say({ type: 'worker-lost' });
    expect(await failed).toContain('exited during launch');
    // One that says it is ready and dies, both in one chunk, is a loss of its own: the attempt fails, its owner is told, and
    // nothing is sent to a host that has no worker.
    const brief = browser.reattach?.().catch((error: unknown) => String(error));
    say({ type: 'ready' }, { type: 'worker-lost' });
    expect(await brief).toContain('exited during launch');
    expect(lost).toBe(2);
    const before = asked.length;
    expect(await browser.location().catch((error: unknown) => String(error))).toContain('browser worker is closed');
    expect(asked).toHaveLength(before);
    const attached = browser.reattach?.();
    say({ type: 'ready' });
    await attached;
    expect(JSON.parse(asked.at(-1) ?? '{}')).toMatchObject({
      method: 'reattach',
      params: { memory: { pages: { T1: 'work-pg-1' }, secrets: false } },
    });
    const answered = browser.location();
    const { id } = JSON.parse(asked.at(-1) ?? '{}') as { id: number };
    say({ id, ok: true, result: { activePageId: null, pages: [] } });
    expect((await answered).pages).toEqual([]);

    await browser.close();
    expect(closes).toBeGreaterThan(0);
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
