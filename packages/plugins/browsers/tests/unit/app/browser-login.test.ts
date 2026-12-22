import { describe, it } from 'bun:test';
import should from 'should';
import {
  BROWSER_LOGIN_CLOSED_POLL_MS,
  BROWSER_LOGIN_OPEN_POLL_MS,
  type BrowserLoginPort,
  type BrowserLoginPortFactory,
  type BrowserLoginSnapshot,
  browserLoginPort,
  DaemonBrowserLoginStore,
  type ScheduleBrowserLoginPoll,
} from '../../../app/lib/browser-login.ts';
import type { BrowserDaemon as DaemonConnection } from '../../../app/lib/scope.ts';
import { type BrowserLoginAction, type BrowserLoginStatus, BrowsersEndpoints } from '../../../contract/index.ts';
import { daemonConnection, recordingClient } from '../../support/app/client.ts';

const daemonA = daemonConnection({ daemonId: 'daemon-a' });
const daemonB = daemonConnection({ daemonId: 'daemon-b' });

const closed = { state: 'closed', profilePrimed: false } as const;

/** An open window is a live credential — every fixture carries its own. */
const openOn = (password: string): Record<string, unknown> => ({
  state: 'open',
  profilePrimed: true,
  openedAt: '2026-07-31T00:00:00.000Z',
  expiresAt: '2026-07-31T00:10:00.000Z',
  connection: { host: '127.0.0.1', port: 5951, password, sshTunnel: 'ssh -L 5951:127.0.0.1:5951 daemon' },
});

const statusOf = (snapshot: BrowserLoginSnapshot | null): BrowserLoginStatus | null =>
  snapshot !== null && snapshot.state !== 'unknown' && snapshot.state !== 'step-up-required' ? snapshot : null;

const passwordOf = (snapshot: BrowserLoginSnapshot | null): string | undefined => {
  const status = statusOf(snapshot);
  // Narrowed by state, so this keeps compiling once the protocol status
  // becomes a union that carries `connection` on the open member alone.
  return status !== null && status.state === 'open' ? status.connection?.password : undefined;
};

interface Deferred {
  readonly promise: Promise<void>;
  readonly release: () => void;
}

const deferred = (): Deferred => {
  const box: { release: () => void } = { release: () => undefined };
  const promise = new Promise<void>(resolve => {
    box.release = resolve;
  });
  return { promise, release: () => box.release() };
};

interface LoginCall {
  readonly kind: 'status' | 'act';
  readonly action?: BrowserLoginAction;
}

/** A daemon that answers exactly what one test tells it to, in call order. */
class FakeLoginPort implements BrowserLoginPort {
  readonly calls: LoginCall[] = [];
  readonly #answer: (call: LoginCall, index: number) => Promise<unknown>;

  constructor(answer: (call: LoginCall, index: number) => Promise<unknown>) {
    this.#answer = answer;
  }

  status(): Promise<unknown> {
    return this.#record({ kind: 'status' });
  }

  act(action: BrowserLoginAction): Promise<unknown> {
    return this.#record({ kind: 'act', action });
  }

  get kinds(): string[] {
    return this.calls.map(call => call.kind);
  }

  #record(call: LoginCall): Promise<unknown> {
    const index = this.calls.length;
    this.calls.push(call);
    return this.#answer(call, index);
  }
}

interface ScheduledPoll {
  readonly delayMs: number;
  readonly run: () => void;
  cancelled: boolean;
}

/** Deterministic stand-in for setTimeout; the canceller is what it returns. */
class ManualScheduler {
  readonly scheduled: ScheduledPoll[] = [];

  readonly schedule: ScheduleBrowserLoginPoll = (run, delayMs) => {
    const entry: ScheduledPoll = { run, delayMs, cancelled: false };
    this.scheduled.push(entry);
    return () => {
      entry.cancelled = true;
    };
  };

  get live(): ScheduledPoll[] {
    return this.scheduled.filter(entry => !entry.cancelled);
  }
}

const only =
  (port: BrowserLoginPort): BrowserLoginPortFactory =>
  () =>
    port;

const byDaemon =
  (ports: Readonly<Record<string, BrowserLoginPort>>): BrowserLoginPortFactory =>
  daemon => {
    const port = ports[daemon.daemonId];
    if (port === undefined) throw new Error(`no fake port for ${daemon.daemonId}`);
    return port;
  };

describe('browserLoginPort', () => {
  it('reads quietly (a mounted panel polling is not the person acting, so no passkey card) and closes with an explicit, schema-validated intent', async () => {
    const { client, calls } = recordingClient(() => closed);
    const port = browserLoginPort(client);

    should(await port.status()).deepEqual(closed);
    await port.act({ action: 'stop', primed: true });
    await port.act({ action: 'start', minutes: 5 });

    const [read, stop, start] = calls;
    // The route is the daemon's own, reached by key through the guarded client: no URL, no header, no credential here.
    should(read).deepEqual({ route: BrowsersEndpoints.loginStatus.key, init: { quiet: true } });
    // Closing says which of the two human answers was given; the daemon is never left to infer "I signed in".
    should(stop).deepEqual({ route: BrowsersEndpoints.login.key, init: { body: { action: 'stop', primed: true } } });
    should(start).deepEqual({ route: BrowsersEndpoints.login.key, init: { body: { action: 'start', minutes: 5 } } });
  });

  it('reads quietly unless the person pressed for it, and then may ask for the passkey', async () => {
    const { client, calls } = recordingClient(() => closed);
    const port = browserLoginPort(client);

    await port.status({ explicit: true });

    should(calls).deepEqual([{ route: BrowsersEndpoints.loginStatus.key, init: { quiet: false } }]);
  });

  it('refuses an intent the schema does not know before anything is sent', () => {
    const { client, calls } = recordingClient(() => closed);
    const port = browserLoginPort(client);
    should(() => port.act({ action: 'open' } as never)).throw();
    should(calls).have.length(0);
  });
});

describe('DaemonBrowserLoginStore', () => {
  it('reports a daemon it has never read as not-read rather than closed', () => {
    const store = new DaemonBrowserLoginStore(only(new FakeLoginPort(() => Promise.resolve(closed))));

    // null is the banner's "render nothing" case. Answering `closed` here
    // would claim a window is shut before anyone has asked the daemon.
    should(store.getSnapshot(daemonA.daemonId)).be.null();
  });

  it('immediately refetches authoritative state after an action', async () => {
    const port = new FakeLoginPort(() => Promise.resolve(openOn('secret-a')));
    const store = new DaemonBrowserLoginStore(only(port));

    const view = await store.act(daemonA, { action: 'start' });

    // The POST's own status is not the last word: teardown and startup keep
    // running after it answers, so the GET is what the banner renders.
    should(port.kinds).deepEqual(['act', 'status']);
    should(port.calls[0]?.action).deepEqual({ action: 'start' });
    should(view).deepEqual(openOn('secret-a'));
    should(store.getSnapshot(daemonA.daemonId)).deepEqual(openOn('secret-a'));
  });

  it('turns a failed read into unknown rather than pretending the window closed', async () => {
    const store = new DaemonBrowserLoginStore(only(new FakeLoginPort(() => Promise.reject(new Error('offline')))));

    // It resolves. A rejection would leave the banner rendering nothing, which
    // is indistinguishable from a login window that is actually shut.
    should(await store.refresh(daemonA)).deepEqual({ state: 'unknown', error: 'offline' });
    should(store.getSnapshot(daemonA.daemonId)).deepEqual({ state: 'unknown', error: 'offline' });
  });

  it('says the passkey is wanted, not unknown, when the read-back after Open is refused for want of the step-up', async () => {
    const refused = Object.assign(new Error('confirm it is you'), { status: 403, code: 'grant_step_up_required' });
    const port = new FakeLoginPort(call => (call.kind === 'act' ? Promise.resolve(closed) : Promise.reject(refused)));
    const store = new DaemonBrowserLoginStore(only(port));

    const view = await store.act(daemonA, { action: 'start' });

    // Not `unknown` ("something broke") and not `closed` (nothing drawn): the window was asked for and the result waits.
    should(view).deepEqual({ state: 'step-up-required' });
    should(store.getSnapshot(daemonA.daemonId)).deepEqual({ state: 'step-up-required' });
    // Any other 403 is still a failure.
    const other = new DaemonBrowserLoginStore(
      only(new FakeLoginPort(() => Promise.reject(Object.assign(new Error('no'), { status: 403, code: 'denied' })))),
    );
    should(await other.refresh(daemonA)).deepEqual({ state: 'unknown', error: 'no' });
  });

  it("shows the window only from the answer to the person's own confirm, and a second refusal stays a refusal", async () => {
    const refused = Object.assign(new Error('confirm it is you'), { status: 403, code: 'grant_step_up_required' });
    const reads: (boolean | undefined)[] = [];
    const port: BrowserLoginPort = {
      status: options => {
        reads.push(options?.explicit);
        return options?.explicit === true && reads.length > 2
          ? Promise.resolve(openOn('secret-a'))
          : Promise.reject(refused);
      },
      act: () => Promise.resolve(closed),
    };
    const store = new DaemonBrowserLoginStore(only(port));

    should(await store.refresh(daemonA)).deepEqual({ state: 'step-up-required' });
    // The first confirm is dismissed (the daemon refuses again): nothing is shown.
    should(await store.confirm(daemonA)).deepEqual({ state: 'step-up-required' });
    // The second is answered: only now is the window known.
    should(passwordOf(await store.confirm(daemonA))).equal('secret-a');
    should(reads).deepEqual([undefined, true, true]);
  });

  it('keeps the window the person confirmed through the next quiet refusal (no step-up window on the machine), until its own expiry', async () => {
    const refused = Object.assign(new Error('confirm it is you'), { status: 403, code: 'grant_step_up_required' });
    const scheduler = new ManualScheduler();
    const clock = { now: Date.parse('2026-07-31T00:05:00.000Z') };
    const port: BrowserLoginPort = {
      // stepUpWindowMinutes = 0: only the person's own press is answered, every quiet read is refused.
      status: options => (options?.explicit === true ? Promise.resolve(openOn('secret-a')) : Promise.reject(refused)),
      act: () => Promise.resolve(closed),
    };
    const store = new DaemonBrowserLoginStore(only(port), { schedule: scheduler.schedule, now: () => clock.now });
    store.subscribe(daemonA, () => undefined);
    await store.refresh(daemonA);
    should(store.getSnapshot(daemonA.daemonId)).deepEqual({ state: 'step-up-required' });

    should(passwordOf(await store.confirm(daemonA))).equal('secret-a');
    should(scheduler.live.at(-1)?.delayMs).equal(BROWSER_LOGIN_OPEN_POLL_MS);

    // The next quiet poll (~2 s later) is refused again: the open window the daemon showed must not flip back.
    scheduler.live.at(-1)?.run();
    await store.refresh(daemonA);
    should(passwordOf(store.getSnapshot(daemonA.daemonId))).equal('secret-a');
    should(scheduler.live.at(-1)?.delayMs).equal(BROWSER_LOGIN_OPEN_POLL_MS);

    // Its own expiry drops it: nothing is drawn for a window the daemon has not shown for this moment.
    clock.now = Date.parse('2026-07-31T00:10:00.000Z');
    await store.refresh(daemonA);
    should(store.getSnapshot(daemonA.daemonId)).deepEqual({ state: 'step-up-required' });
    // And a dropped window is not resurrected by a later refusal.
    await store.refresh(daemonA);
    should(store.getSnapshot(daemonA.daemonId)).deepEqual({ state: 'step-up-required' });
  });

  it('never holds a window the person did not confirm, and any other answer or action replaces a confirmed one', async () => {
    const refused = Object.assign(new Error('confirm it is you'), { status: 403, code: 'grant_step_up_required' });
    const answers: Record<string, () => Promise<unknown>> = {};
    const port: BrowserLoginPort = {
      status: options => (options?.explicit === true ? answers.explicit!() : answers.quiet!()),
      act: () => Promise.resolve(closed),
    };
    const store = new DaemonBrowserLoginStore(only(port), { now: () => Date.parse('2026-07-31T00:05:00.000Z') });

    // A window a quiet read returned (never the person's confirm) is shown, but a later refusal does not keep it.
    answers.quiet = () => Promise.resolve(openOn('quiet'));
    should(passwordOf(await store.refresh(daemonA))).equal('quiet');
    answers.quiet = () => Promise.reject(refused);
    should(await store.refresh(daemonA)).deepEqual({ state: 'step-up-required' });

    // A confirmed window is replaced by a quiet answer that says closed.
    answers.explicit = () => Promise.resolve(openOn('secret-a'));
    should(passwordOf(await store.confirm(daemonA))).equal('secret-a');
    answers.quiet = () => Promise.resolve(closed);
    should(await store.refresh(daemonA)).deepEqual(closed);
    answers.quiet = () => Promise.reject(refused);
    should(await store.refresh(daemonA)).deepEqual({ state: 'step-up-required' });

    // A confirmed window is dropped by the person's next action: the read-back after it must earn its own yes.
    should(passwordOf(await store.confirm(daemonA))).equal('secret-a');
    should(await store.act(daemonA, { action: 'start' })).deepEqual({ state: 'step-up-required' });
    // A refused confirm shows nothing, even over a held window.
    should(passwordOf(await store.confirm(daemonA))).equal('secret-a');
    answers.explicit = () => Promise.reject(refused);
    should(await store.confirm(daemonA)).deepEqual({ state: 'step-up-required' });
  });

  it('polls a refused read like a closed window, not like something happening', async () => {
    const refused = Object.assign(new Error('x'), { status: 403, code: 'grant_step_up_required' });
    const scheduler = new ManualScheduler();
    const store = new DaemonBrowserLoginStore(only(new FakeLoginPort(() => Promise.reject(refused))), {
      schedule: scheduler.schedule,
    });
    store.subscribe(daemonA, () => undefined);
    await store.refresh(daemonA);

    should(scheduler.live.at(-1)?.delayMs).equal(BROWSER_LOGIN_CLOSED_POLL_MS);
  });

  it('describes a non-Error failure of both a read and an action', async () => {
    const reader = new DaemonBrowserLoginStore(only(new FakeLoginPort(() => Promise.reject('nope'))));
    should(await reader.refresh(daemonA)).deepEqual({
      state: 'unknown',
      error: 'Cannot reach the browser-login window.',
    });

    const actor = new DaemonBrowserLoginStore(
      only(new FakeLoginPort(call => (call.kind === 'act' ? Promise.reject('nope') : Promise.resolve(closed)))),
    );
    should(await actor.act(daemonA, { action: 'confirm' })).deepEqual({
      state: 'unknown',
      error: 'Browser-login action failed.',
    });
  });

  it('rejects a status the protocol schema does not recognise, for a read and an action', async () => {
    const unreadable = { state: 'ajar', profilePrimed: 'yes' };
    const message = 'The daemon returned an unreadable browser-login status.';
    const store = new DaemonBrowserLoginStore(only(new FakeLoginPort(() => Promise.resolve(unreadable))));

    should(await store.refresh(daemonA)).deepEqual({ state: 'unknown', error: message });
    should(await store.act(daemonA, { action: 'stop', primed: false })).deepEqual({ state: 'unknown', error: message });
    // Nothing unvalidated ever became the snapshot.
    should(store.getSnapshot(daemonA.daemonId)).deepEqual({ state: 'unknown', error: message });
  });

  it('never lets a stale pre-action poll hide an open login window', async () => {
    const gate = deferred();
    const port = new FakeLoginPort(async (_call, index) => {
      if (index === 0) {
        await gate.promise;
        return closed;
      }
      return openOn('secret-a');
    });
    const store = new DaemonBrowserLoginStore(only(port));

    const stalePoll = store.refresh(daemonA);
    await store.act(daemonA, { action: 'start' });
    should(statusOf(store.getSnapshot(daemonA.daemonId))?.state).equal('open');

    gate.release();
    // The stale read still answers its own caller...
    should(await stalePoll).deepEqual(closed);
    // ...but it may not publish over the action that overtook it.
    should(statusOf(store.getSnapshot(daemonA.daemonId))?.state).equal('open');
  });

  it('never lets a superseded action reinstall the connection it was authorised by', async () => {
    const post = deferred();
    const seen: DaemonConnection[] = [];
    const stalePort = new FakeLoginPort(async () => {
      await post.promise;
      return openOn('old-secret');
    });
    const freshPort = new FakeLoginPort(() => Promise.resolve(closed));
    const store = new DaemonBrowserLoginStore(daemon => {
      seen.push(daemon);
      return seen.length === 1 ? stalePort : freshPort;
    });

    // The action POSTs on the connection it was given...
    const action = store.act(daemonA, { action: 'start' });
    // ...and the daemon is re-paired elsewhere before that POST answers.
    const rotated = daemonConnection({ daemonId: 'daemon-a' });
    should(await store.refresh(rotated)).deepEqual(closed);

    post.release();
    // The superseded action answers its own caller with its own POST status...
    should(passwordOf(await action)).equal('old-secret');
    // ...and stops there. Reading on would have rebound the daemon to the
    // obsolete connection and published its dead VNC password.
    should(store.getSnapshot(daemonA.daemonId)).deepEqual(closed);
    should(stalePort.kinds).deepEqual(['act']);
    should(seen.map(connection => connection.client)).deepEqual([daemonA.client, rotated.client]);
  });

  it('never lets an older action publish over a newer one or satisfy its read', async () => {
    const first = deferred();
    const second = deferred();
    const port = new FakeLoginPort(async (_call, index) => {
      if (index === 0) {
        await first.promise;
        return openOn('from-the-older-action');
      }
      if (index === 1) {
        await second.promise;
        return openOn('from-the-newer-action');
      }
      return openOn('authoritative-after-the-newer-action');
    });
    const store = new DaemonBrowserLoginStore(only(port));

    const older = store.act(daemonA, { action: 'start' });
    const newer = store.act(daemonA, { action: 'confirm' });

    first.release();
    should(passwordOf(await older)).equal('from-the-older-action');
    // The older action started no read at all. One started here would carry
    // the newer action's generation, and the newer action's own read would
    // then dedupe onto it — returning state observed before its POST applied.
    should(port.kinds).deepEqual(['act', 'act']);
    should(store.getSnapshot(daemonA.daemonId)).be.null();

    second.release();
    should(passwordOf(await newer)).equal('authoritative-after-the-newer-action');
    should(port.kinds).deepEqual(['act', 'act', 'status']);
    should(passwordOf(store.getSnapshot(daemonA.daemonId))).equal('authoritative-after-the-newer-action');
  });

  it('restarts the poll when a replaced connection subscribes to listeners already attached', async () => {
    const scheduler = new ManualScheduler();
    const port = new FakeLoginPort(() => Promise.resolve(openOn('secret-a')));
    const store = new DaemonBrowserLoginStore(() => port, { schedule: scheduler.schedule });

    store.subscribe(daemonA, () => undefined);
    should(await store.refresh(daemonA)).deepEqual(openOn('secret-a'));
    should(scheduler.live).have.length(1);

    // A second listener joining a daemon that is already polling reads nothing.
    store.subscribe(daemonA, () => undefined);
    should(port.calls).have.length(1);

    const rotated = daemonConnection({ daemonId: 'daemon-a' });
    store.subscribe(rotated, () => undefined);
    // The rebind dropped the old credential and cancelled its poll. Counting
    // listeners alone would skip the read here and leave the two listeners
    // that stayed attached watching a daemon nothing polls.
    should(store.getSnapshot(daemonA.daemonId)).be.null();
    should(port.calls).have.length(2);

    should(passwordOf(await store.refresh(rotated))).equal('secret-a');
    should(port.calls).have.length(2);
    should(scheduler.live).have.length(1);
  });

  it('keeps two daemons reading at once apart, down to the promise and the password', async () => {
    const gateA = deferred();
    const gateB = deferred();
    const portA = new FakeLoginPort(async () => {
      await gateA.promise;
      return openOn('secret-a');
    });
    const portB = new FakeLoginPort(async () => {
      await gateB.promise;
      return openOn('secret-b');
    });
    const store = new DaemonBrowserLoginStore(byDaemon({ 'daemon-a': portA, 'daemon-b': portB }));

    const readA = store.refresh(daemonA);
    const readB = store.refresh(daemonB);
    // The two reads are identically shaped. Coalescing them would hand one
    // daemon's VNC password to a reader looking at the other.
    should(readA === readB).be.false();

    gateA.release();
    gateB.release();
    await Promise.all([readA, readB]);

    should(portA.calls).have.length(1);
    should(portB.calls).have.length(1);
    should(passwordOf(store.getSnapshot(daemonA.daemonId))).equal('secret-a');
    should(passwordOf(store.getSnapshot(daemonB.daemonId))).equal('secret-b');
  });

  it('shares one in-flight read within a daemon and starts a fresh one afterwards', async () => {
    const gate = deferred();
    const port = new FakeLoginPort(async () => {
      await gate.promise;
      return closed;
    });
    const store = new DaemonBrowserLoginStore(only(port));

    const first = store.refresh(daemonA);
    const second = store.refresh(daemonA);
    should(first === second).be.true();

    gate.release();
    await first;
    should(port.calls).have.length(1);

    await store.refresh(daemonA);
    should(port.calls).have.length(2);
  });

  it('polls every 30s while closed and every 2s while something is happening', async () => {
    const scheduler = new ManualScheduler();
    const port = new FakeLoginPort((_call, index) => Promise.resolve(index === 0 ? closed : openOn('secret-a')));
    const store = new DaemonBrowserLoginStore(only(port), { schedule: scheduler.schedule });

    let notified = 0;
    const unsubscribe = store.subscribe(daemonA, () => {
      notified += 1;
    });
    // The first listener kicks the read; asking again joins that same one.
    should(await store.refresh(daemonA)).deepEqual(closed);
    should(port.calls).have.length(1);
    should(scheduler.live).have.length(1);
    should(scheduler.live[0]?.delayMs).equal(BROWSER_LOGIN_CLOSED_POLL_MS);

    scheduler.scheduled[0]?.run();
    should(passwordOf(await store.refresh(daemonA))).equal('secret-a');
    should(port.calls).have.length(2);
    should(scheduler.scheduled[0]?.cancelled).be.true();
    should(scheduler.live).have.length(1);
    should(scheduler.live[0]?.delayMs).equal(BROWSER_LOGIN_OPEN_POLL_MS);
    should(notified).equal(2);

    // An unmounted banner must not keep the daemon busy.
    unsubscribe();
    should(scheduler.live).be.empty();
  });

  it('does not poll a daemon nobody is listening to', async () => {
    const scheduler = new ManualScheduler();
    const port = new FakeLoginPort(() => Promise.resolve(openOn('secret-a')));
    const store = new DaemonBrowserLoginStore(only(port), { schedule: scheduler.schedule });

    await store.refresh(daemonA);
    await store.act(daemonA, { action: 'stop', primed: true });

    should(scheduler.scheduled).be.empty();
  });

  it('schedules on real timers when no scheduler is injected', async () => {
    const port = new FakeLoginPort(() => Promise.resolve(closed));
    const store = new DaemonBrowserLoginStore(only(port));

    const unsubscribe = store.subscribe(daemonA, () => undefined);
    should(await store.refresh(daemonA)).deepEqual(closed);
    // Unsubscribing must clear the real timeout, not merely forget it.
    unsubscribe();

    should(port.calls).have.length(1);
  });

  it('drops an answer from a connection that has since been replaced', async () => {
    const gate = deferred();
    const seen: DaemonConnection[] = [];
    const stalePort = new FakeLoginPort(async () => {
      await gate.promise;
      return openOn('old-secret');
    });
    const freshPort = new FakeLoginPort(() => Promise.resolve(closed));
    const store = new DaemonBrowserLoginStore(daemon => {
      seen.push(daemon);
      return seen.length === 1 ? stalePort : freshPort;
    });

    let notified = 0;
    store.subscribe(daemonA, () => {
      notified += 1;
    });
    const staleRead = store.refresh(daemonA);

    // Same daemon, re-paired: a rotated device token, so the answer still in
    // flight was authorised by a connection that no longer exists.
    const rotated = daemonConnection({ daemonId: 'daemon-a' });
    should(await store.refresh(rotated)).deepEqual(closed);
    should(seen).have.length(2);
    should(seen[1]?.client === rotated.client).be.true();
    // The replacement itself told the banner the old credential is gone.
    should(notified).be.aboveOrEqual(2);

    gate.release();
    should(passwordOf(await staleRead)).equal('old-secret');
    should(store.getSnapshot(daemonA.daemonId)).deepEqual(closed);
    should(passwordOf(store.getSnapshot(daemonA.daemonId))).be.undefined();
  });

  it('clears exactly one daemon on unpair, cancelling only its poll and its reads', async () => {
    const scheduler = new ManualScheduler();
    const gate = deferred();
    const portA = new FakeLoginPort(async (_call, index) => {
      if (index === 1) await gate.promise;
      return openOn('secret-a');
    });
    const portB = new FakeLoginPort(() => Promise.resolve(openOn('secret-b')));
    const store = new DaemonBrowserLoginStore(byDaemon({ 'daemon-a': portA, 'daemon-b': portB }), {
      schedule: scheduler.schedule,
    });

    store.subscribe(daemonA, () => undefined);
    store.subscribe(daemonB, () => undefined);
    await store.refresh(daemonA);
    await store.refresh(daemonB);
    should(scheduler.live).have.length(2);

    const readAcrossUnpair = store.refresh(daemonA);
    should(store.clearDaemon(daemonA.daemonId)).be.true();

    should(store.getSnapshot(daemonA.daemonId)).be.null();
    should(passwordOf(store.getSnapshot(daemonB.daemonId))).equal('secret-b');
    should(scheduler.live).have.length(1);
    should(scheduler.live[0]?.delayMs).equal(BROWSER_LOGIN_OPEN_POLL_MS);

    gate.release();
    // The unpaired daemon's own read still answers, and still cannot publish.
    should(passwordOf(await readAcrossUnpair)).equal('secret-a');
    should(store.getSnapshot(daemonA.daemonId)).be.null();

    // Clearing a daemon that is already gone is not an error, and a re-paired
    // daemon starts from not-read rather than from its old credential.
    should(store.clearDaemon(daemonA.daemonId)).be.false();
  });
});
