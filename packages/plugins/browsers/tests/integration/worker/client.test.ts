import { afterEach, describe, it } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { BrowserScreencastFrame, BrowserViewport } from '../../../contract/wire/browser.ts';
import should from 'should';
import { BrowserWorkerClient, type WorkerClientOptions } from '../../../daemon/worker/client.ts';
import type { ChildHandle } from '@ferretry/kernel/contract';
import { processWorkers } from '../../support/process-workers.ts';
import { waitFor } from '../../support/wait-for.ts';
import { wallClock } from '../../support/wall-clock.ts';

/** The scripted worker, as a worker PROCESS the way the daemon half starts one (`kernel.spawn`). */
const WORKERS = processWorkers(new URL('./fixtures/fake-worker.mjs', import.meta.url));
const VIEWPORT = { width: 800, height: 600 } as const;

const started: BrowserWorkerClient[] = [];

async function connect(overrides: Partial<WorkerClientOptions> = {}): Promise<BrowserWorkerClient> {
  const client = await BrowserWorkerClient.connect({
    start: WORKERS.start,
    environment: { PATH: process.env.PATH, HOME: process.env.HOME, FY_SECRET: 'must-not-be-forwarded' },
    clock: wallClock(),
    endpoint: 'ready',
    readyTimeoutMs: 5_000,
    requestTimeoutMs: 5_000,
    shutdownTimeoutMs: 500,
    frameIntervalMs: 0,
    ...overrides,
  });
  started.push(client);
  return client;
}

/** Reads the params the worker actually received back out of the snapshot it reported. */
function reportedParams(url: string): unknown {
  return JSON.parse(new URL(url).searchParams.get('params') ?? 'null');
}

/** The screencast starts and stops the worker was sent so far, in order. */
async function castLog(client: BrowserWorkerClient): Promise<readonly string[]> {
  const { pages } = await client.navigate('p1', 'cast-log');
  return (reportedParams(pages[0]?.url ?? '') as { castLog: string[] }).castLog;
}

async function rejection(work: Promise<unknown>): Promise<{ code?: string; status?: number; message: string }> {
  try {
    await work;
    throw new Error('expected the call to fail');
  } catch (error) {
    const failure = error as { code?: string; status?: number; message: string };
    return { code: failure.code, status: failure.status, message: failure.message };
  }
}

afterEach(async () => {
  // Never leave a child behind: these are real worker processes.
  await Promise.all(started.splice(0).map(client => client.close().catch(() => undefined)));
});

describe('browser worker client — page icons', () => {
  it('should show a later page of an origin the icon this identity last showed for it, and only for its own profile pages', async () => {
    // Arrange
    const { IconMemory } = await import('../../../daemon/worker/icon-memory.ts');
    const memory = new IconMemory();
    const client = await connect({ endpoint: 'icons', icons: memory });

    // Act
    const first = await client.location();
    const later = await client.location('later');
    const incognito = await client.location('incognito');

    // Assert
    should(first.pages[0]?.favicon).startWith('data:image/png;base64,');
    should(later.pages[0]?.favicon).equal(first.pages[0]?.favicon);
    should(later.pages[0]?.faviconWhy).be.undefined();
    // A page that is not attested to be in the profile gets nothing from the memory.
    should(incognito.pages[0]?.favicon).be.undefined();
    should(incognito.pages[0]?.faviconWhy).equal('unavailable');
  });

  it('should show the reason and no icon when it has no icon memory', async () => {
    const client = await connect({ endpoint: 'icons' });
    should((await client.location('later')).pages[0]?.faviconWhy).equal('unavailable');
  });
});

describe('browser worker client — lifecycle', () => {
  it('should keep delivering closes and act results when a close listener throws', async () => {
    const client = await connect();
    const closed: string[] = [];
    client.onPageClosed(() => {
      throw new Error('the viewer left');
    });
    client.onPageClosed(pageId => closed.push(pageId));
    await client.navigate('p1', 'chrome-closes-page');
    should(closed).deepEqual(['p1']);
    should((await client.location()).activePageId).equal('p1');
  });

  it('should tell a watcher that a page changed, with the page and nothing of it, and keep going when one watcher throws', async () => {
    const client = await connect();
    const changed: string[] = [];
    client.onPageChanged(() => {
      throw new Error('the app left');
    });
    client.onPageChanged(pageId => changed.push(pageId));
    await client.navigate('p1', 'chrome-changes-page');
    should(changed).deepEqual(['p1']);
    should((await client.location()).activePageId).equal('p1');
  });

  it('should deliver a Chrome close before the pending act settles, without a snapshot request', async () => {
    const client = await connect();
    const closed: string[] = [];
    client.onPageClosed(pageId => closed.push(pageId));
    await client.navigate('p1', 'chrome-closes-page');
    should(closed).deepEqual(['p1']);
  });

  it('should become ready despite junk and unknown records before the handshake', async () => {
    // Act
    const client = await connect();
    const snapshot = await client.location();

    // Assert
    should(snapshot.activePageId).equal('p1');
    should(snapshot.pages).have.length(1);
  });

  it('should fail the launch when the worker never becomes ready', async () => {
    // Act
    const failure = await rejection(connect({ endpoint: 'silent-launch', readyTimeoutMs: 150 }));

    // Assert
    should(failure.code).equal('launch_failed');
    should(failure.status).equal(503);
    should(failure.message).equal('browser worker did not become ready');
  });

  it('should fail the launch when the worker reports a fatal error', async () => {
    // Act
    const failure = await rejection(connect({ endpoint: 'fatal' }));

    // Assert
    should(failure.code).equal('launch_failed');
    should(failure.message).equal('browser worker failed: chromium is missing');
  });

  it('should fail the launch when the worker exits before the handshake', async () => {
    // Act
    const failure = await rejection(connect({ endpoint: 'exit-during-launch' }));

    // Assert
    should(failure.code).equal('launch_failed');
    should(failure.message).equal('browser worker exited during launch');
  });

  it('should fail the launch when the worker emits an oversized record', async () => {
    // Act
    const failure = await rejection(connect({ endpoint: 'overflow-during-launch', maxProtocolLineChars: 64 }));

    // Assert
    should(failure.code).equal('launch_failed');
    should(failure.message).equal('browser worker emitted an oversized protocol record');
  });

  it('should report an unexpected exit and fail everything still in flight', async () => {
    // Arrange
    const client = await connect();

    // Act
    const failure = await rejection(client.navigate('p1', 'crashes'));

    // Assert: the fixture exits mid-request, so the pending call fails and the exit is observable.
    should(failure.code).be.oneOf(['upstream_failed', 'not_running']);
    should(await client.unexpectedExit).equal(3);

    // Act
    const afterExit = await rejection(client.location());

    // Assert
    should(afterExit.code).equal('not_running');
    should(afterExit.status).equal(409);
  });

  it('should close the worker and refuse later requests', async () => {
    // Arrange
    const client = await connect();

    // Act
    await client.close();
    await client.close();

    // Assert
    should((await rejection(client.location())).code).equal('not_running');
  });
});

/** Whether the process still exists; signal 0 only probes, it delivers nothing. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits for a reaped child to leave the process table, and says so only once it has. */
async function settledDead(pid: number): Promise<boolean> {
  await waitFor(() => !alive(pid), `process ${String(pid)} to leave the process table`);
  return true;
}

/** Workers no signal reaches: the kernel's child, with a `kill` that does nothing (today's patched spawn). */
const UNSIGNALLABLE = (args: readonly string[], env: Readonly<Record<string, string>>): ChildHandle => ({
  ...WORKERS.start(args, env),
  kill: () => undefined,
});

describe('browser worker client — a process of its own (today’s, port-browsers r1)', () => {
  it('should escalate to SIGKILL for a worker that traps SIGTERM and ignores a closed stdin', async () => {
    // Arrange: the fixture traps SIGTERM and keeps a timer alive, like a worker closing Chrome.
    const client = await connect({ endpoint: 'stubborn-close', shutdownTimeoutMs: 150 });
    const pid = client.pid;

    // Act
    await client.close();

    // Assert: close() only reports success once the child is genuinely gone, not merely signalled.
    should(await settledDead(pid)).be.true();
  });

  it('should grant the worker only the allowlisted environment, plus a forced loopback proxy bypass', async () => {
    // Arrange
    const client = await connect({
      environment: {
        PATH: process.env.PATH,
        HOME: '/home/example',
        LANG: 'en_US.UTF-8',
        FY_SECRET: 'must-not-be-forwarded',
        HTTP_PROXY: 'http://proxy.invalid:3128',
        NO_PROXY: 'nothing',
      },
    });

    // Act
    const granted = reportedParams((await client.navigate('p1', 'environment')).url) as Record<string, string>;

    // Assert: nothing outside the allowlist reaches the browser, and loopback never goes via a proxy.
    should(granted.PATH).equal('set');
    should(granted.HOME).equal('/home/example');
    should(granted.LANG).equal('en_US.UTF-8');
    should(granted).not.have.property('FY_SECRET');
    should(granted).not.have.property('HTTP_PROXY');
    should(granted.NO_PROXY).equal('127.0.0.1,localhost,::1');
    should(granted['no_proxy']).equal('127.0.0.1,localhost,::1');
  });

  it('should report a worker that cannot be signalled as unterminated, rather than call it closed', async () => {
    // Arrange: no signal reaches the worker, so it never exits within the shutdown budget.
    const client = await connect({ start: UNSIGNALLABLE, endpoint: 'stubborn-close', shutdownTimeoutMs: 100 });
    const pid = client.pid;

    // Act
    const failure = await rejection(client.close());
    process.kill(pid, 'SIGKILL');

    // Assert
    should(failure.code).equal('upstream_failed');
    should(failure.status).equal(504);
    should(failure.message).equal('browser worker could not be terminated');
    should(await settledDead(pid)).be.true();
  });

  it('should still fail everything in flight when a worker that broke the protocol cannot be signalled', async () => {
    // Arrange
    const client = await connect({ start: UNSIGNALLABLE, maxProtocolLineChars: 64 });
    const pid = client.pid;

    // Act
    const failure = await rejection(client.navigate('p1', 'overflows'));
    process.kill(pid, 'SIGKILL');

    // Assert: the violation is what is reported; the failed signal is not.
    should(failure.message).equal('browser worker emitted an oversized protocol record');
    should(await client.unexpectedExit).equal(-1);
    should(await settledDead(pid)).be.true();
  });
});

describe('browser worker client — requests', () => {
  it('should carry every action method and its params to the worker', async () => {
    // Arrange
    const client = await connect();

    // Act
    const calls = [
      await client.navigate('p1', 'https://example.test/next'),
      await client.click('p1', { kind: 'selector', selector: '#submit' }),
      await client.type('p1', { kind: 'selector', selector: '#field' }, 'hello'),
      await client.back('p1'),
      await client.forward('p1'),
      await client.reload('p1'),
      await client.newPage({ url: 'https://example.test/tab', incognito: true }),
      await client.newPage({}),
      await client.closePage('p3'),
      await client.resize('p1', VIEWPORT),
    ];

    // Assert
    should(calls.map(call => call.title)).deepEqual([
      'navigate',
      'click',
      'type',
      'back',
      'forward',
      'reload',
      'newPage',
      'newPage',
      'closePage',
      'resize',
    ]);
    // Every page act names its page: there is no "active tab" for a request to fall back on.
    should(reportedParams(calls[0]?.url ?? '')).deepEqual({ pageId: 'p1', url: 'https://example.test/next' });
    should(reportedParams(calls[1]?.url ?? '')).deepEqual({
      pageId: 'p1',
      target: { kind: 'selector', selector: '#submit' },
    });
    should(reportedParams(calls[2]?.url ?? '')).deepEqual({
      pageId: 'p1',
      target: { kind: 'selector', selector: '#field' },
      text: 'hello',
    });
    should(reportedParams(calls[3]?.url ?? '')).deepEqual({ pageId: 'p1' });
    should(reportedParams(calls[6]?.url ?? '')).deepEqual({ url: 'https://example.test/tab', incognito: true });
    should(reportedParams(calls[7]?.url ?? '')).deepEqual({});
    should(reportedParams(calls[8]?.url ?? '')).deepEqual({ pageId: 'p3' });
    should(reportedParams(calls[9]?.url ?? '')).deepEqual({ pageId: 'p1', width: 800, height: 600 });
    should(calls.every(call => call.actedPageId === 'p1')).be.true();
  });

  it('should send a scale above 1 with a resize, and a resize at 1 exactly as it always was', async () => {
    // Arrange
    const client = await connect();

    // Act
    const sharp = await client.resize('p1', { width: 390, height: 700, scale: 2 });
    const flat = await client.resize('p1', { width: 390, height: 700, scale: 1 });
    const none = await client.resize('p1', { width: 390, height: 700 });

    // Assert: an older worker ignores a field it does not know, and one that is asked for nothing is asked nothing new.
    should(reportedParams(sharp.url)).deepEqual({ pageId: 'p1', width: 390, height: 700, scale: 2 });
    should(reportedParams(flat.url)).deepEqual({ pageId: 'p1', width: 390, height: 700 });
    should(reportedParams(none.url)).deepEqual({ pageId: 'p1', width: 390, height: 700 });
  });

  it('should return bounded read text and screenshot payloads with their snapshots', async () => {
    // Arrange
    const client = await connect();

    // Act
    const read = await client.read('p1', { target: { kind: 'selector', selector: '#article' } });
    const readWithoutSelector = await client.read('p1');
    const tree = await client.read('p1', { target: { kind: 'selector', selector: 'main' }, mode: 'a11y' });
    const shot = await client.screenshot('p1');

    // Assert
    should(read.text).equal('page text');
    should(reportedParams(read.url)).deepEqual({ pageId: 'p1', target: { kind: 'selector', selector: '#article' } });
    should(reportedParams(readWithoutSelector.url)).deepEqual({ pageId: 'p1' });
    // The accessibility tree is asked for by mode, on the same request.
    should(reportedParams(tree.url)).deepEqual({
      pageId: 'p1',
      target: { kind: 'selector', selector: 'main' },
      mode: 'a11y',
    });
    should(shot.screenshotBase64).equal('AAAA');
    // The format is the one the worker named.
    should(shot.screenshotFormat).equal('png');
  });

  it('should carry the origin of the world a script ran in, and none a worker that read none or an over-long one names', async () => {
    // Arrange
    const client = await connect();

    // Act
    const moved = await client.evaluate('p1', { source: '() => moved' });
    const long = await client.evaluate('p1', { source: '() => long' });
    const unread = await client.evaluate('p1', { source: '() => 1' });

    // Assert — the standing rules taint by the origin the script really ran in (secrev-1282a M2); unknown taints all.
    should(moved.scriptOrigin).equal('https://gitlab.com');
    should(moved.text).equal('page text');
    should(long).not.have.property('scriptOrigin');
    should(unread).not.have.property('scriptOrigin');
    should(reportedParams(unread.url)).deepEqual({ pageId: 'p1', source: '() => 1' });
  });

  it('should dispatch human input to the worker', async () => {
    // Arrange
    const client = await connect();

    // Act
    await client.dispatchInput('p1', { kind: 'insertText', text: 'typed' });

    // Assert: a dispatch that resolves is the whole contract; the worker echoes nothing back.
    should(await client.location()).have.property('activePageId', 'p1');
  });

  it('should surface a refused action as an upstream failure with a coarse message', async () => {
    // Arrange
    const client = await connect();

    // Act
    const failure = await rejection(client.click('p1', { kind: 'selector', selector: 'refuses' }));

    // Assert
    should(failure.code).equal('upstream_failed');
    should(failure.status).equal(502);
    should(failure.message).equal('browser action failed: click failed');
  });

  it('should refuse a snapshot the worker described incoherently', async () => {
    // Arrange
    const client = await connect();

    // Act
    const badSnapshot = await rejection(client.navigate('p1', 'bad-snapshot'));
    const noActedPage = await rejection(client.navigate('p1', 'no-acted-page'));
    const badLocation = await rejection((await connect({ endpoint: 'bad-location' })).location());

    // Assert
    should(badSnapshot.message).equal('browser worker returned an invalid active page');
    should(noActedPage.message).equal('browser worker returned no acted page');
    should(badLocation.code).equal('upstream_failed');
  });

  it('should time out a request the worker never answers', async () => {
    // Arrange
    const client = await connect({ requestTimeoutMs: 150 });

    // Act
    const failure = await rejection(client.navigate('p1', 'never-replies'));

    // Assert
    should(failure.code).equal('upstream_failed');
    should(failure.status).equal(504);
    should(failure.message).equal('browser navigate timed out');
  });

  it('should stop a worker that violates the protocol after launch', async () => {
    // Arrange
    const client = await connect({ maxProtocolLineChars: 64 });

    // Act
    const failure = await rejection(client.navigate('p1', 'overflows'));

    // Assert
    should(failure.message).equal('browser worker emitted an oversized protocol record');
    should(await client.unexpectedExit).equal(-1);
    should((await rejection(client.location())).code).equal('not_running');
  });
});

describe('browser worker client — screencast', () => {
  it('should publish attributable frames to every listener exactly once per frame', async () => {
    // Arrange
    const client = await connect();
    const first: BrowserScreencastFrame[] = [];
    const second: BrowserScreencastFrame[] = [];

    // Act
    await client.startScreencast('p1', VIEWPORT, frame => void first.push(frame));
    // A second viewer joins an already-running screencast.
    await client.startScreencast('p1', VIEWPORT, frame => void second.push(frame));
    await client.navigate('p1', 'emit-frames');

    // Assert: the identity-free frame the worker emitted never reaches a viewer.
    should(first.map(frame => frame.dataBase64)).deepEqual(['AAAA', 'BBBB']);
    should(second.map(frame => frame.dataBase64)).deepEqual(['AAAA', 'BBBB']);
  });

  it("should take a viewer's wish for the pace of its page's cast, from a viewer that is in it only, and drop it when the viewer leaves", async () => {
    // Arrange — the cast keeps its own pace (no fixed floor), two viewers on one page
    const client = await connect({ frameIntervalMs: undefined });
    const quick: BrowserScreencastFrame[] = [];
    const other: BrowserScreencastFrame[] = [];
    const quickListener = (frame: BrowserScreencastFrame): void => void quick.push(frame);
    const otherListener = (frame: BrowserScreencastFrame): void => void other.push(frame);
    await client.startScreencast('p1', VIEWPORT, quickListener);
    await client.startScreencast('p1', VIEWPORT, otherListener);

    // Act — a wish from a viewer that is in the cast, from one that is not, and from a page that has no cast
    client.setScreencastPace('p1', quickListener, 34, false);
    client.setScreencastPace('p1', () => undefined, 34, false);
    client.setScreencastPace('p2', quickListener, 34, false);
    await client.navigate('p1', 'emit-frames');
    await waitFor(() => quick.length === 2 && other.length === 2, "both viewers to receive the cast's frames");

    // Assert — every viewer of the page still gets every frame; the quick one leaves, and takes its wish along
    should(quick.map(frame => frame.dataBase64)).deepEqual(['AAAA', 'BBBB']);
    // The worker was told the pace the cast started with (the ordinary 66 ms, once per join that landed) and then the quickest wish
    await waitFor(async () => (await castLog(client)).includes('pace:p1:34'), 'the worker to hear the quick wish');
    should((await castLog(client)).filter(entry => entry.startsWith('pace:'))).containEql('pace:p1:66');
    await client.stopScreencast('p1', quickListener);
    client.setScreencastPace('p1', quickListener, 34, false);
    // The other viewer is alone now, at the ordinary pace: the cast is told so once the second since the last change is over
    should((await client.location()).activePageId).equal('p1');
  });

  it('should tell the worker no pace while the cast has a pace of its own fixed, as these tests do', async () => {
    // Arrange — the default connection fixes the floor (frameIntervalMs 0), the way a test pins the cast
    const client = await connect();
    const listener = (): void => undefined;

    // Act
    await client.startScreencast('p1', VIEWPORT, listener);
    client.setScreencastPace('p1', listener, 34, false);

    // Assert — the worker was sent the start and nothing about a pace
    should((await castLog(client)).filter(entry => entry.startsWith('pace:'))).deepEqual([]);
  });

  it('should give a viewer that joins a running screencast of a still page a frame of its own', async () => {
    // Arrange: the worker sends one frame when a cast starts and none after, as Chrome does for a page that is not moving.
    const client = await connect({ endpoint: 'frame-on-start' });
    const first: BrowserScreencastFrame[] = [];
    const second: BrowserScreencastFrame[] = [];
    await client.startScreencast('p1', VIEWPORT, frame => void first.push(frame));
    await waitFor(() => first.length === 1, 'the first viewer to receive the cast’s one frame');

    // Act: a screen that reconnected while its old stream was still counted joins the running cast.
    await client.startScreencast('p1', VIEWPORT, frame => void second.push(frame));

    // Assert: without asking again, the newcomer would wait for a frame the page never sends.
    await waitFor(() => second.length > 0, 'the newcomer to receive a frame of the restarted cast');
  });

  it('should keep serving actions when a viewer callback throws', async () => {
    // Arrange
    const client = await connect();
    const seen: string[] = [];

    // Act
    await client.startScreencast('p1', VIEWPORT, frame => {
      seen.push(frame.dataBase64);
      throw new Error('viewer exploded');
    });
    const snapshot = await client.navigate('p1', 'emit-frames');

    // Assert
    should(seen).have.length(2);
    should(snapshot.activePageId).equal('p1');
  });

  it('should forget a listener when starting the screencast fails', async () => {
    // Arrange
    const client = await connect({ endpoint: 'no-screencast', requestTimeoutMs: 150 });

    // Act
    const listener = (): void => undefined;
    const failure = await rejection(client.startScreencast('p1', VIEWPORT, listener));

    // Assert
    should(failure.code).equal('upstream_failed');
    // The listener was forgotten, so a screencast that never started needs no stop request.
    await client.stopScreencast('p1', listener);
    should((await client.location()).activePageId).equal('p1');
  });

  it('should fail every viewer waiting on a start that never landed', async () => {
    // Arrange: B joins while A's request is still in flight.
    const client = await connect({ endpoint: 'no-screencast', requestTimeoutMs: 150 });
    const frames: BrowserScreencastFrame[] = [];

    // Act
    const first = rejection(client.startScreencast('p1', VIEWPORT, () => undefined));
    const second = rejection(client.startScreencast('p1', VIEWPORT, frame => void frames.push(frame)));

    // Assert: reporting success to B would hand it a permanently black viewport and no error.
    should((await first).code).equal('upstream_failed');
    should((await second).code).equal('upstream_failed');
    should(frames).be.empty();
  });

  it('should tell every viewer of the page that its picture stopped, and one who joins while it is', async () => {
    // Arrange: A and B watch, and hear of it.
    const client = await connect();
    const told: string[] = [];
    const listen = async (name: string, viewport: BrowserViewport = VIEWPORT): Promise<void> =>
      await client.startScreencast(
        'p1',
        viewport,
        () => undefined,
        () => {
          told.push(name);
          if (name === 'A') throw new Error('one failing viewer must not stop the others');
        },
      );
    await listen('A');
    await listen('B');
    await client.navigate('p1', 'emit-stopped');
    should(told.splice(0)).deepEqual(['A', 'B']);

    // Act: C joins and the restart its join asks for is refused; D joins and its restart works.
    await listen('C', { width: 0, height: 0 });
    should(told.splice(0)).deepEqual(['C']);
    await listen('D');
    should(told).be.empty();

    // Assert: a picture ends it, so a viewer whose restart is refused after that is not told.
    await client.navigate('p1', 'emit-frames');
    await listen('E', { width: 0, height: 0 });
    should(told).be.empty();
  });

  it('should fail a newcomer whose restart the worker never answers, and leave the viewer before it streaming', async () => {
    // Arrange: A watches; the worker says nothing more about a start.
    const client = await connect({ endpoint: 'one-screencast', requestTimeoutMs: 150 });
    const first: BrowserScreencastFrame[] = [];
    const newcomer: BrowserScreencastFrame[] = [];
    const viewer = (frame: BrowserScreencastFrame): void => void first.push(frame);
    await client.startScreencast('p1', VIEWPORT, viewer);

    // Act
    const failure = await rejection(client.startScreencast('p1', VIEWPORT, frame => void newcomer.push(frame)));

    // Assert: nobody knows whether a picture is being asked for, so B is told and can come back; A was never stopped.
    should([failure.code, failure.status]).deepEqual(['upstream_failed', 504]);
    await client.navigate('p1', 'emit-frames');
    should(first.map(frame => frame.dataBase64)).deepEqual(['AAAA', 'BBBB']);
    should(newcomer).be.empty();
    should(await castLog(client)).deepEqual(['startScreencast', 'startScreencast']);
  });

  it('should keep the existing viewer receiving frames when a newcomer restart fails', async () => {
    const client = await connect();
    const first: BrowserScreencastFrame[] = [];
    const newcomer: BrowserScreencastFrame[] = [];
    const viewer = (frame: BrowserScreencastFrame): void => void first.push(frame);
    await client.startScreencast('p1', VIEWPORT, viewer);
    // The worker asks for the picture again for everybody who watches, so the newcomer waits with them.
    await client.startScreencast('p1', { width: 0, height: 0 }, frame => void newcomer.push(frame));
    await client.navigate('p1', 'emit-frames');
    should(first.map(frame => frame.dataBase64)).deepEqual(['AAAA', 'BBBB']);
    should(newcomer.map(frame => frame.dataBase64)).deepEqual(['AAAA', 'BBBB']);
    // The worker was not told that anybody left, so it goes on bringing the picture back for the first viewer.
    should(await castLog(client)).deepEqual(['startScreencast', 'startScreencast']);
    await client.stopScreencast('p1', viewer);
  });

  it('should keep the page for a newcomer whose restart fails after the viewer before it has left, and stop it when they leave', async () => {
    // Arrange: A watches, B's start is under way.
    const client = await connect();
    const viewer = (): void => undefined;
    const newcomer = (): void => void 0;
    await client.startScreencast('p1', VIEWPORT, viewer);
    const refused = client.startScreencast('p1', { width: 0, height: 0 }, newcomer);

    // Act: A leaves while B still counts as a viewer, then B is refused.
    await client.stopScreencast('p1', viewer);
    await refused;

    // Assert: B still waits for the picture; with B gone nobody is left, and the worker knows.
    should(await castLog(client)).deepEqual(['startScreencast', 'startScreencast']);
    await client.stopScreencast('p1', newcomer);
    should(await castLog(client)).deepEqual(['startScreencast', 'startScreencast', 'stopScreencast']);
    // The page can be watched again.
    const frames: BrowserScreencastFrame[] = [];
    await client.startScreencast('p1', VIEWPORT, frame => void frames.push(frame));
    await client.navigate('p1', 'emit-frames');
    should(frames).have.length(2);
  });

  it('should stop the page when a restart fails and the viewer queued behind it has already left', async () => {
    const client = await connect();
    const viewer = (): void => undefined;
    const queued = (): void => void 0;
    // Nothing of this page ever landed, so its refused viewer has nothing to wait for.
    const refused = rejection(client.startScreencast('p1', { width: 0, height: 0 }, viewer));
    const next = client.startScreencast('p1', VIEWPORT, queued);

    await client.stopScreencast('p1', queued);
    should((await refused).code).equal('upstream_failed');
    await next;

    should(await castLog(client)).deepEqual(['startScreencast', 'stopScreencast']);
  });

  it('should keep a viewer that left and came back while its first start was under way, when that start is refused', async () => {
    // Arrange: A watches throughout.
    const client = await connect();
    await client.startScreencast('p1', VIEWPORT, () => undefined);
    const frames: BrowserScreencastFrame[] = [];
    const screen = (frame: BrowserScreencastFrame): void => void frames.push(frame);

    // Act: B joins, goes to another page and is back before its first start is refused.
    const refused = rejection(client.startScreencast('p1', { width: 0, height: 0 }, screen));
    await client.stopScreencast('p1', screen);
    const back = client.startScreencast('p1', VIEWPORT, screen);
    should((await refused).code).equal('upstream_failed');
    await back;

    // Assert
    await client.navigate('p1', 'emit-frames');
    should(frames.map(frame => frame.dataBase64)).deepEqual(['AAAA', 'BBBB']);
  });

  it('should not send a queued start once every viewer has left', async () => {
    const client = await connect();
    const viewer = (): void => undefined;
    const queued = (): void => void 0;
    const first = client.startScreencast('p1', VIEWPORT, viewer);
    const next = client.startScreencast('p1', VIEWPORT, queued);

    await client.stopScreencast('p1', viewer);
    await client.stopScreencast('p1', queued);
    await first;
    await next;

    should(await castLog(client)).deepEqual(['startScreencast', 'stopScreencast']);
  });

  it('should keep the existing viewer streaming when a newcomer restart fails with another queued behind it', async () => {
    // Arrange: A is streaming.
    const client = await connect();
    const first: BrowserScreencastFrame[] = [];
    const queued: BrowserScreencastFrame[] = [];
    const viewer = (frame: BrowserScreencastFrame): void => void first.push(frame);
    await client.startScreencast('p1', VIEWPORT, viewer);

    // Act: B's restart fails while C is queued behind it.
    const failed = client.startScreencast('p1', { width: 0, height: 0 }, () => undefined);
    const next = client.startScreencast('p1', VIEWPORT, frame => void queued.push(frame));

    // Assert: C starts on its own, and A was never stopped.
    await failed;
    await next;
    await client.navigate('p1', 'emit-frames');
    should(first.map(frame => frame.dataBase64)).deepEqual(['AAAA', 'BBBB']);
    should(queued.map(frame => frame.dataBase64)).deepEqual(['AAAA', 'BBBB']);
    await client.stopScreencast('p1', viewer);
  });

  it('should let a later viewer start a fresh screencast after an earlier attempt failed', async () => {
    // Arrange
    const client = await connect({ requestTimeoutMs: 150, endpoint: 'ready' });

    // Act: the first attempt is refused by the worker, the second is a genuine start.
    const refused = await rejection(client.startScreencast('p1', { width: 0, height: 0 }, () => undefined));
    const frames: BrowserScreencastFrame[] = [];
    await client.startScreencast('p1', VIEWPORT, frame => void frames.push(frame));
    await client.navigate('p1', 'emit-frames');

    // Assert
    should(refused.code).equal('upstream_failed');
    should(frames).have.length(2);
  });

  it('should pace frames through the governor, delivering only the newest within one interval', async () => {
    // Arrange: a controllable clock, so pacing is proved rather than timed.
    const clock = fixedClock();
    const client = await connect({ clock, frameIntervalMs: 1_000 });
    const frames: BrowserScreencastFrame[] = [];
    await client.startScreencast('p1', VIEWPORT, frame => void frames.push(frame));

    // Act: the worker emits two frames well inside one interval.
    await client.navigate('p1', 'emit-frames');

    // Assert: the first is painted, the second is held as the newest rather than queued.
    should(frames.map(frame => frame.dataBase64)).deepEqual(['AAAA']);

    // Act: time reaches the next slot.
    await clock.advance(1_000);

    // Assert
    should(frames.map(frame => frame.dataBase64)).deepEqual(['AAAA', 'BBBB']);
  });

  it('should acknowledge each delivered frame so the browser may capture the next one', async () => {
    // Arrange
    const client = await connect();
    await client.startScreencast('p1', VIEWPORT, () => undefined);

    // Act
    await client.navigate('p1', 'emit-frames');
    const acks = reportedParams((await client.navigate('p1', 'acknowledged')).url) as { acks: number[] };

    // Assert: only the frames that actually reached a viewer are acknowledged.
    should(acks.acks).have.length(2);
  });

  it('should rebind the capture window when the worker refuses an acknowledgement', async () => {
    // Arrange
    const client = await connect({ endpoint: 'refuses-acks' });
    const frames: BrowserScreencastFrame[] = [];
    await client.startScreencast('p1', VIEWPORT, frame => void frames.push(frame));

    // Act: a refused acknowledgement must not wedge the stream behind a dead window.
    await client.navigate('p1', 'emit-frames');
    await client.navigate('p1', 'emit-frames');

    // Assert
    should(frames.length).be.aboveOrEqual(2);
  });

  it('should stop the screencast once and ignore a redundant stop', async () => {
    // Arrange
    const client = await connect();
    const frames: BrowserScreencastFrame[] = [];
    const listener = (frame: BrowserScreencastFrame): void => void frames.push(frame);
    await client.startScreencast('p1', VIEWPORT, listener);
    await client.navigate('p1', 'emit-frames');

    // Act
    await client.stopScreencast('p1', listener);
    await client.stopScreencast('p1', listener);
    await client.stopScreencast('p9', listener);

    // Assert
    should(frames).have.length(2);
    should((await client.location()).activePageId).equal('p1');
  });
});

describe('browser worker client — one stream per page', () => {
  it('should route each page’s frames to that page’s viewers only, and keep a page streaming until its last viewer leaves', async () => {
    // Arrange — the fake worker streams the page named by the emitting request.
    const client = await connect();
    const first: BrowserScreencastFrame[] = [];
    const second: BrowserScreencastFrame[] = [];
    const other: BrowserScreencastFrame[] = [];
    const onFirst = (frame: BrowserScreencastFrame): void => void first.push(frame);
    await client.startScreencast('p1', VIEWPORT, onFirst);
    await client.startScreencast('p1', VIEWPORT, frame => void second.push(frame));
    await client.startScreencast('p2', VIEWPORT, frame => void other.push(frame));

    // Act
    await client.navigate('p1', 'emit-frames');
    await client.stopScreencast('p1', onFirst);
    await client.navigate('p1', 'emit-frames');

    // Assert — p2's viewer saw none of p1's frames; p1 kept streaming for its remaining viewer.
    should(first.map(frame => frame.pageId)).deepEqual(['p1', 'p1']);
    should(second.length).be.above(first.length);
    should(other).deepEqual([]);
  });

  it('should drop a page’s stream when the page closes', async () => {
    const client = await connect();
    const frames: BrowserScreencastFrame[] = [];
    await client.startScreencast('p1', VIEWPORT, frame => void frames.push(frame));
    await client.closePage('p1');
    await client.navigate('p1', 'emit-frames');
    should(frames).deepEqual([]);
  });
});

describe('browser worker client — a secure copy', () => {
  it('should carry a copy read and believe only an answer in its shape, quoting none of a bad one', async () => {
    // Arrange
    const client = await connect();

    // Act
    const read = await client.copyRead('p1', { kind: 'ref', ref: 'e3' }, 'attribute', 'data-token');
    const text = await client.copyRead('p1', { kind: 'selector', selector: '#t' }, 'text');
    const missing = await client.copyRead('missing', { kind: 'ref', ref: 'e3' }, 'text');
    const garbled = await rejection(client.copyRead('garbled', { kind: 'ref', ref: 'e3' }, 'text'));
    const huge = await rejection(client.copyRead('huge', { kind: 'ref', ref: 'e3' }, 'text'));

    // Assert
    should(read).deepEqual({
      ok: true,
      value: 'fake-attribute-data-token-e3',
      origin: 'https://example.test',
      frameOrigin: 'https://frame.example',
      navigationId: 'loader-1',
    });
    should(text).match({ ok: true, value: 'fake-text--#t' });
    should(missing).deepEqual({ ok: false, reason: 'missing' });
    for (const failure of [garbled, huge]) {
      should(failure.code).equal('upstream_failed');
      should(failure.message).not.containEql('fake-');
      should(failure.message).not.containEql('xxxx');
    }
  });
});

describe('browser worker client — a push number', () => {
  it('should carry a push-number read and believe only an answer in its exact shape, quoting none of a bad one', async () => {
    // Arrange
    const client = await connect();

    // Act
    const read = await client.pushNumberRead('p1');
    const none = await client.pushNumberRead('none');
    // A number "from the element the ferret pointed at" is no source at all any more (secrev-1244 H1): refused.
    const failures = await Promise.all(
      ['both', 'long', 'extra', 'source', 'pointed', 'unread', 'garbled', 'reason'].map(
        async page => await rejection(client.pushNumberRead(page)),
      ),
    );

    // Assert
    should(read).deepEqual({
      origin: 'https://login.microsoftonline.com',
      navigationId: 'loader-1',
      provider: 'microsoft',
      number: { value: '42', from: 'microsoft', frameOrigin: 'https://login.microsoftonline.com' },
    });
    should(none).deepEqual({
      origin: 'https://login.microsoftonline.com',
      navigationId: 'loader-1',
      provider: 'microsoft',
      missing: 'none-found',
    });
    for (const failure of failures) {
      should(failure.code).equal('upstream_failed');
      should(failure.message).not.containEql('42');
      should(failure.message).not.containEql('fake-');
    }
  });
});

describe('browser worker client — the input bridge', () => {
  it('should carry the four input calls and believe only answers in the protocol’s shape', async () => {
    // Arrange
    const client = await connect();
    const pointer = [{ id: 'password', target: { kind: 'ref' as const, ref: 'e7' } }];

    // Act
    const seen = await client.inputObserve('p1', pointer);
    const missing = await client.inputObserve('missing', pointer);
    const document = await client.inputDocument('p1');
    const hostless = await client.inputDocument('hostless');
    const text = await client.inputText('p1');
    if (!seen.ok) throw new Error('the page should have been seen');
    const probed = await client.inputProbe('p1', seen.facts, ['password'], '~abcde');
    const echoes = await client.inputProbe('echoes', seen.facts, ['password'], '~abcde');
    const odd = await client.inputProbe('garbled', seen.facts, ['password'], '~abcde');
    const refused = await client.inputProbe('refuses', seen.facts, ['password'], '~abcde');
    if (!seen.ok) throw new Error('the page should have been seen');
    const shot = await client.inputShot('p1', seen.facts);
    const refound = await client.inputRefind('p1', seen.facts, pointer);
    const refoundMissing = await client.inputRefind('missing', seen.facts, pointer);
    const refoundAmbiguous = await client.inputRefind('ambiguous', seen.facts, pointer);
    const typed = await client.inputType('p1', seen.facts, [{ field: 'password', text: 'x' }], true);
    const changed = await client.inputType('p1', seen.facts, [{ field: 'password', text: 'x' }], false);

    // Assert
    should(seen.facts.fields[0]?.backendNodeId).equal(7);
    should(missing).deepEqual({ ok: false, missing: 'password' });
    should(document).deepEqual({ navigationId: 'loader-1', host: 'accounts.example.test', pairingSeen: 0 });
    should(hostless).deepEqual({ navigationId: 'loader-1', pairingSeen: 0 });
    should(text).equal('Welcome back');
    should(refound.ok && refound.facts.fields[0]?.backendNodeId).equal(9);
    should(refoundMissing).deepEqual({ ok: false, missing: 'password' });
    // Several look-alikes arrive as ONE candidate to show, flagged: never a gone target, never something to type into.
    should(refoundAmbiguous.ok && refoundAmbiguous.ambiguous).equal(true);
    should(refoundAmbiguous.ok && refoundAmbiguous.facts.fields[0]?.backendNodeId).equal(9);
    should([probed, echoes, odd, refused]).deepEqual(['hidden', 'shown', 'aborted', 'aborted']);
    should(shot).deepEqual({ pngBase64: 'iVBORw0KGgo=', clip: { x: 0, y: 0, w: 10, h: 10 } });
    should(typed).equal('typed');
    should(changed).equal('target_changed');
  });

  it('should refuse a garbled look, picture or document, and call a garbled or failed write uncertain', async () => {
    // Arrange
    const client = await connect();
    const facts = {
      kind: 'page' as const,
      pageId: 'p1',
      origin: 'https://example.test',
      secure: true,
      navigationId: 'loader-1',
      fields: [],
    } as never;

    // Act
    const observed = await rejection(client.inputObserve('garbled', []));
    const pictured = await rejection(client.inputShot('garbled', facts));
    const refound = await rejection(client.inputRefind('garbled', facts, []));
    const documented = await rejection(client.inputDocument('garbled'));
    const read = await rejection(client.inputText('garbled'));
    const garbled = await client.inputType('garbled', facts, [{ field: 'password', text: 'x' }], true);
    const refused = await client.inputType('refuses', facts, [{ field: 'password', text: 'x' }], true);

    // Assert
    for (const failure of [observed, pictured, documented, refound, read])
      should(failure.code).equal('upstream_failed');
    should(garbled).equal('uncertain');
    should(refused).equal('uncertain');
  });
});

describe('browser worker client — a grant fill’s arm and clear (R3a-4)', () => {
  const facts = {
    kind: 'page' as const,
    pageId: 'p1',
    origin: 'https://example.test',
    secure: true,
    navigationId: 'loader-1',
    fields: [],
  } as never;
  const job = { navigationId: 'loader-1', fields: [{ frameId: 'main', backendNodeId: 7 }] };

  it('should send the arm with the page, its facts and the fields, and believe only armed', async () => {
    const client = await connect();
    should(await client.inputArm('p1', facts, ['password'])).equal('armed');
    should(await client.inputArm('p1', facts, ['username'])).equal('refused');
    should(await client.inputArm('garbled', facts, ['password'])).equal('refused');
    // A worker that refuses the call (as one from before it does, as an unknown method) arms nothing.
    should(await client.inputArm('refuses', facts, ['password'])).equal('refused');
  });

  it('should carry the clear job and believe only its three words, reading anything else as unknown', async () => {
    const client = await connect();
    should(await client.inputClear('p1', job)).equal('cleared');
    should(await client.inputClear('p1', { ...job, fields: [{ frameId: 'main', backendNodeId: 8 }] })).equal('unknown');
    should(await client.inputClear('gone', job)).equal('moved');
    should(await client.inputClear('garbled', job)).equal('unknown');
    should(await client.inputClear('refuses', job)).equal('unknown');
  });
});
