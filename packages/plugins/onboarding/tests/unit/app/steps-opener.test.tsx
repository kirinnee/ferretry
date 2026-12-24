/**
 * m2 — a just-paired machine with steps not looked at yet opens its steps page by itself (Onboarding's device view).
 * Drawn as the shell draws a device view: the rows and the paired list are the test's, the router is a real one.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  deviceViewHarness,
  ensureDom,
  fakeReachRow,
  interact,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
} from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { instantFromEpochMs } from '@ferretry/std';
import half from '../../../app/index.ts';
import { leaveNotSaved, nowSaved } from '../../../app/features/setup-flow/not-saved.ts';
import { markProjectSetupShown } from '../../../app/features/setup-flow/project-resume.ts';
import { browserLedgerStorage } from '../../../app/features/setup-flow/use-setup-flow.ts';
import { createStepsOpener } from '../../../app/views/steps-opener.tsx';

ensureDom();

const A = `fy_daemon_${'a'.repeat(43)}`;
const B = `fy_daemon_${'b'.repeat(43)}`;

const step = (state: 'pending' | 'found' | 'done') => ({
  plugin: 'logins',
  id: 'login',
  title: 'Sign in',
  order: 30,
  state,
});

/** One machine's Onboarding client: `GET /v1/onboarding` answers these step states (or fails). */
function machineClient(
  daemon: string,
  state: 'pending' | 'found' | 'done' | 'fails' | 'bad-shape' | 'silent' | 'finished-with-new-ready',
  setUp = false,
) {
  const calls: string[] = [];
  const now = { state };
  const client = {
    call: async (route: string) => {
      calls.push(route);
      if (now.state === 'fails') throw new Error('unreachable');
      if (now.state === 'bad-shape') return { steps: 'not a list' };
      if (now.state === 'silent') return await new Promise(() => undefined);
      // A finished setup an upgrade gave a tool's Ready step: it reads pending, and the daemon still says complete.
      if (now.state === 'finished-with-new-ready')
        return {
          steps: [step('done'), { ...step('pending'), plugin: 'claude-code', id: 'ready', order: 31 }],
          complete: true,
          setUp: true,
        };
      return { steps: [step(now.state as 'pending')], complete: now.state !== 'pending', setUp };
    },
    subscribe: () => () => {},
  } as unknown as PluginClient;
  noteClientDaemon(client as never, daemon);
  return {
    client,
    calls,
    answer: (next: typeof state) => {
      now.state = next;
    },
  };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};

/** Waits in short real steps (the unit guard refuses a long wait) until `done` is true, at most 1.5 s. */
const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 150 && !done(); i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
};

const FIRST_RUN = { plugin: 'onboarding', id: 'onboarding', path: '/onboarding', label: 'Onboarding' } as const;
const FLOW = { plugin: 'onboarding', id: 'flow', path: 'onboarding/setup', label: 'Setup' } as const;

let view: Mounted | null = null;
/** Moves the page's performance clock on (the notice's press guard reads it), instead of waiting that long for real. */
let skipped = 0;
const realNow = performance.now.bind(performance);
const pass = (ms: number): void => {
  skipped += ms;
  performance.now = () => realNow() + skipped;
};
afterEach(async () => {
  skipped = 0;
  performance.now = realNow;
  await view?.unmount();
  view = null;
  window.history.replaceState(null, '', '/');
});

/** The view drawn with `already` paired at the start; returns the harness and every address it was sent to. */
async function open(already: readonly string[], address = '/', recent = false, readWaitMs?: number) {
  window.history.replaceState(null, '', address);
  const harness = deviceViewHarness({ plugin: 'onboarding', fragments: [] });
  harness.setPaired(already, undefined, { recent });
  const went: string[] = [];
  const replaced: (boolean | undefined)[] = [];
  const View = createStepsOpener(readWaitMs === undefined ? {} : { readWaitMs });
  view = await mount(
    <RouterProvider screens={[FIRST_RUN, FLOW]}>
      <harness.Harness>
        <View
          navigate={(to, options) => {
            went.push(to);
            replaced.push(options?.replace);
          }}
        />
      </harness.Harness>
    </RouterProvider>,
  );
  await settle();
  return { harness, went, replaced };
}

/** A machine joins the paired list while the tab is open and its row comes. */
async function pairNow(
  harness: Awaited<ReturnType<typeof open>>['harness'],
  paired: readonly string[],
  rows: readonly ReturnType<typeof fakeReachRow>[],
) {
  await interact(() => {
    harness.setPaired(paired);
    harness.setRows(rows);
  });
  await settle();
}

describe('m2 a just-paired machine opens its steps page by itself', () => {
  it('declares its one device view', () => {
    expect(Object.keys(half.shell.device ?? {})).toEqual(['steps-opener']);
  });

  it('opens the steps page of a machine paired now that has steps not looked at yet, once', async () => {
    const b = machineClient(B, 'pending');
    const { harness, went } = await open([]);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(went).toEqual([`/d/${B}/onboarding/setup?phase=daemon&journey=add-daemon`]);
    // A later change of the list or the rows decides nothing again.
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(went).toHaveLength(1);
    expect(b.calls).toEqual(['GET /v1/onboarding']);
  });

  it('opens the machine a pairing page just handed over to: paired minutes ago, already in the list when the view first draws', async () => {
    const b = machineClient(B, 'pending');
    const { harness, went, replaced } = await open([B], `/d/${B}`, true);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(went).toEqual([`/d/${B}/onboarding/setup?phase=daemon&journey=add-daemon`]);
    expect(replaced).toEqual([true]);
  });

  it('does not open a machine paired long ago when the view first draws (a reload sends no one to setup)', async () => {
    const b = machineClient(B, 'pending');
    const { harness, went } = await open([B]);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(went).toEqual([]);
  });

  it('m2 opens by REPLACING the entry Access navigated to, so Back never lands on a second one', async () => {
    const b = machineClient(B, 'pending');
    const { harness, went, replaced } = await open([]);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(went).toHaveLength(1);
    expect(replaced).toEqual([true]);
  });

  it('opens nothing for a machine already paired when the view first drew, and never reads it', async () => {
    const a = machineClient(A, 'pending');
    const { harness, went } = await open([A]);
    await interact(() => harness.setRows([fakeReachRow({ daemon: A, client: a.client })]));
    await settle();
    expect(went).toEqual([]);
    expect(a.calls).toEqual([]);
  });

  it('opens nothing when the machine has nothing left to look at', async () => {
    const b = machineClient(B, 'found');
    const { harness, went } = await open([]);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(b.calls).toEqual(['GET /v1/onboarding']);
    expect(went).toEqual([]);
  });

  it('O9-6 pairing a new device to a finished machine never opens setup for the Ready step an upgrade added', async () => {
    const b = machineClient(B, 'finished-with-new-ready');
    const { harness, went } = await open([]);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(b.calls).toEqual(['GET /v1/onboarding']);
    expect(went).toEqual([]);
  });

  it('m2 a set-up machine with no recorded step answers does not open, as v4 skipped one', async () => {
    const b = machineClient(B, 'pending', true);
    const { harness, went } = await open([]);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(b.calls).toEqual(['GET /v1/onboarding']);
    expect(went).toEqual([]);
  });

  it('m2 a machine that is not set up opens', async () => {
    const b = machineClient(B, 'pending', false);
    const { harness, went } = await open([]);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(went).toEqual([`/d/${B}/onboarding/setup?phase=daemon&journey=add-daemon`]);
  });

  it('opens nothing when the steps cannot be read', async () => {
    const b = machineClient(B, 'fails');
    const { harness, went } = await open([]);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(went).toEqual([]);
  });

  // A machine whose steps cannot be read is SAID, never silently left: the notice claims nothing about whether it is set up.
  const notice = (): HTMLElement | null => view?.container.querySelector('[data-setup-unread]') ?? null;

  for (const [why, state] of [
    ['an error', 'fails'],
    ['an answer of the wrong shape', 'bad-shape'],
    ['no answer in time', 'silent'],
  ] as const)
    it(`says so plainly, and offers Try again, when the steps cannot be read (${why}); it opens nothing and claims nothing`, async () => {
      const b = machineClient(B, state);
      const { harness, went } = await open([], '/', false, 30);
      await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
      await until(() => notice() !== null);
      expect(went).toEqual([]);
      const said = must(notice(), 'the notice');
      expect(said.textContent).toContain('Could not read the setup of');
      expect(said.textContent).toContain('do not know whether');
      // It never says the machine is set up, or that it is not.
      expect(said.textContent).not.toMatch(/is set up|not set up|finished|complete/i);
      expect(said.querySelector('[data-setup-unread-retry]')?.textContent).toBe('Try again');
      // A status line, never a dialog: nothing is blocked, and it can be let go of.
      expect(said.getAttribute('role')).toBe('status');
      await interact(() => said.querySelector<HTMLButtonElement>('[data-setup-unread-dismiss]')?.click());
      expect(notice()).toBeNull();
    });

  it('Try again reads the machine once more: a machine with steps waiting then opens its setup, and the notice goes', async () => {
    const b = machineClient(B, 'fails');
    const { harness, went } = await open([], '/', false, 30);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(notice()).not.toBeNull();
    b.answer('pending');
    await interact(() =>
      must(notice(), 'the notice').querySelector<HTMLButtonElement>('[data-setup-unread-retry]')?.click(),
    );
    await settle();
    expect(went).toEqual([`/d/${B}/onboarding/setup?phase=daemon&journey=add-daemon`]);
    expect(notice()).toBeNull();
    expect(b.calls).toEqual(['GET /v1/onboarding', 'GET /v1/onboarding']);
  });

  it('Try again on a machine that turns out to be finished opens nothing and just lets the notice go: never trapped', async () => {
    const b = machineClient(B, 'fails', true);
    const { harness, went } = await open([], '/', false, 30);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    b.answer('done');
    await interact(() =>
      must(notice(), 'the notice').querySelector<HTMLButtonElement>('[data-setup-unread-retry]')?.click(),
    );
    await settle();
    expect(went).toEqual([]);
    expect(notice()).toBeNull();
  });

  it('while Try again reads it says so, the button is busy, a second press reads nothing, and it comes back when no answer came', async () => {
    const b = machineClient(B, 'fails');
    const { harness } = await open([], '/', false, 45);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    b.answer('silent');
    const retry = (): HTMLButtonElement =>
      must(notice(), 'the notice').querySelector<HTMLButtonElement>('[data-setup-unread-retry]') as HTMLButtonElement;
    await interact(() => retry().click());
    expect(notice()?.querySelector('[data-setup-unread-trying]')?.textContent).toBe('Trying again…');
    // The status box itself is not marked busy (a screen reader would stay quiet); the button is the app's busy one, so the focus stays on it.
    expect(notice()?.getAttribute('aria-busy')).toBeNull();
    expect(retry().textContent).toBe('Trying again…');
    expect(retry().disabled).toBe(false);
    expect(retry().getAttribute('aria-disabled')).toBe('true');
    await interact(() => retry().click());
    expect(b.calls).toEqual(['GET /v1/onboarding', 'GET /v1/onboarding']);
    await until(() => notice()?.querySelector('[data-setup-unread-trying]') === null);
    expect(notice()?.querySelector('[data-setup-unread-trying]')).toBeNull();
    expect(retry().textContent).toBe('Try again');
    expect(retry().disabled).toBe(false);
  });

  for (const [why, row] of [
    ['offline', { online: false }],
    ['locked', { locked: true }],
  ] as const)
    it(`when the machine is ${why} now, Try again says so in the line and reads nothing`, async () => {
      const b = machineClient(B, 'fails');
      const { harness, went } = await open([], '/', false, 30);
      await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
      await interact(() => harness.setRows([fakeReachRow({ daemon: B, client: b.client, ...row })]));
      await interact(() =>
        must(notice(), 'the notice').querySelector<HTMLButtonElement>('[data-setup-unread-retry]')?.click(),
      );
      const said = must(notice(), 'the notice');
      expect(said.querySelector(`[data-setup-unread-blocked="${why}"]`)?.textContent ?? '').toContain(
        why === 'offline' ? 'is offline right now' : 'is locked to this device',
      );
      expect(b.calls).toEqual(['GET /v1/onboarding']);
      expect(went).toEqual([]);
    });

  // ── 4208 round 1: Dismiss ends a Try again; a late answer never pulls a person away; a removed or reachable machine ───────────────────

  /** A machine whose first read fails and whose later reads wait until the test answers them: `answer(view)` or `fail()`. */
  function heldMachine(daemon: string) {
    const calls: string[] = [];
    const waiting: { resolve: (view: unknown) => void; reject: (error: Error) => void }[] = [];
    const client = {
      call: async (route: string) => {
        calls.push(route);
        if (calls.length === 1) throw new Error('unreachable');
        return await new Promise((resolve, reject) => waiting.push({ resolve, reject }));
      },
      subscribe: () => () => {},
    } as unknown as PluginClient;
    noteClientDaemon(client as never, daemon);
    const pending = { steps: [step('pending')], complete: false, setUp: false };
    return {
      client,
      calls,
      answer: (view: unknown = pending) => waiting.shift()?.resolve(view),
      fail: () => waiting.shift()?.reject(new Error('gone')),
    };
  }
  const pressRetry = () =>
    interact(() => must(notice(), 'the notice').querySelector<HTMLButtonElement>('[data-setup-unread-retry]')?.click());
  const pressDismiss = () =>
    interact(() =>
      must(notice(), 'the notice').querySelector<HTMLButtonElement>('[data-setup-unread-dismiss]')?.click(),
    );
  const moveTo = (path: string) =>
    interact(async () => {
      window.history.pushState(null, '', path);
      window.dispatchEvent(new window.PopStateEvent('popstate'));
    });

  it('a: Dismiss ends a running Try again: its answer opens no setup and the notice does not come back', async () => {
    const b = heldMachine(B);
    const { harness, went } = await open([], '/', false, 5000);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    await pressRetry();
    expect(notice()?.querySelector('[data-setup-unread-trying]')).not.toBeNull();
    await pressDismiss();
    expect(notice()).toBeNull();
    b.answer();
    await settle();
    expect(went).toEqual([]);
    expect(notice()).toBeNull();
  });

  it('b: a Try again that fails after Dismiss does not bring the notice back', async () => {
    const b = heldMachine(B);
    const { harness } = await open([], '/', false, 5000);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    await pressRetry();
    await pressDismiss();
    b.fail();
    await settle();
    expect(notice()).toBeNull();
  });

  it('c: after Dismiss on a machine that was still reading, the next machine Try again works', async () => {
    const b = heldMachine(B);
    const c = machineClient(`fy_daemon_${'c'.repeat(43)}`, 'fails');
    const C = `fy_daemon_${'c'.repeat(43)}`;
    const { harness } = await open([], '/', false, 5000);
    await pairNow(
      harness,
      [B, C],
      [fakeReachRow({ daemon: B, client: b.client }), fakeReachRow({ daemon: C, client: c.client })],
    );
    await pressRetry();
    await pressDismiss();
    // The second machine's notice is now the one shown, and its button reads.
    expect(notice()?.textContent).toContain('Could not read the setup of');
    await pressRetry();
    expect(c.calls).toEqual(['GET /v1/onboarding', 'GET /v1/onboarding']);
  });

  it('a late answer to Try again does not pull the person away: the notice says setup is not finished and offers Open setup', async () => {
    const b = heldMachine(B);
    const { harness, went } = await open([], '/', false, 5000);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    await pressRetry();
    await moveTo('/onboarding');
    b.answer();
    await settle();
    expect(went).toEqual([]);
    const said = must(notice(), 'the notice');
    expect(said.textContent).toContain('Setup is not finished on');
    await interact(() => said.querySelector<HTMLButtonElement>('[data-setup-unread-open]')?.click());
    expect(went).toEqual([`/d/${B}/onboarding/setup?phase=daemon&journey=add-daemon`]);
    // The notice stays until the page has really changed (the address here is only handed to navigate)...
    expect(notice()).not.toBeNull();
    await moveTo(`/d/${B}/onboarding/setup?phase=daemon&journey=add-daemon`);
    // ...and goes once the machine's own setup page is on screen.
    expect(notice()).toBeNull();
  });

  it('a machine removed meanwhile: the notice goes, and its late answer opens nothing', async () => {
    const b = heldMachine(B);
    const { harness, went } = await open([], '/', false, 5000);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    await pressRetry();
    await pairNow(harness, [], []);
    expect(notice()).toBeNull();
    b.answer();
    await settle();
    expect(went).toEqual([]);
    expect(notice()).toBeNull();
  });

  it('a machine that is back, or unlocked, loses the right-now words', async () => {
    const b = machineClient(B, 'fails');
    const { harness } = await open([], '/', false, 30);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    await interact(() => harness.setRows([fakeReachRow({ daemon: B, client: b.client, online: false })]));
    await pressRetry();
    expect(notice()?.querySelector('[data-setup-unread-blocked]')).not.toBeNull();
    await interact(() => harness.setRows([fakeReachRow({ daemon: B, client: b.client })]));
    expect(notice()?.querySelector('[data-setup-unread-blocked]')).toBeNull();
  });

  it('the notice is not drawn on the own setup pages of that machine', async () => {
    const b = machineClient(B, 'fails');
    const { harness } = await open([], '/', false, 30);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(notice()).not.toBeNull();
    await moveTo(`/d/${B}/onboarding/setup?phase=daemon&journey=add-daemon`);
    expect(notice()).toBeNull();
  });

  it('when the notice goes while it had the focus, the focus goes to the main area, never to the body', async () => {
    const main = document.createElement('main');
    main.className = 'fy-main';
    document.body.append(main);
    try {
      const b = machineClient(B, 'fails');
      const { harness } = await open([], '/', false, 30);
      await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
      const dismiss = must(notice(), 'the notice').querySelector<HTMLButtonElement>('[data-setup-unread-dismiss]');
      await interact(() => dismiss?.focus());
      expect(document.activeElement).toBe(dismiss);
      await pressDismiss();
      expect(notice()).toBeNull();
      expect(document.activeElement).toBe(main);
    } finally {
      main.remove();
    }
  });

  it('the name is read when the notice is drawn: a machine renamed meanwhile shows its new name', async () => {
    const b = machineClient(B, 'fails');
    const { harness } = await open([], '/', false, 30);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(notice()?.querySelector('strong')?.textContent).toBe('b-host');
    await interact(() => harness.renameMachine(B, 'Studio mac'));
    expect(notice()?.querySelector('strong')?.textContent).toBe('Studio mac');
  });

  it('a late answer is not pulled to a page the address changed to without a new history entry (a replace keeps the entry key)', async () => {
    const b = heldMachine(B);
    const { harness, went } = await open([], '/', false, 5000);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    await pressRetry();
    await interact(async () => {
      window.history.replaceState(window.history.state, '', '/onboarding');
      window.dispatchEvent(new window.PopStateEvent('popstate'));
    });
    b.answer();
    await settle();
    expect(went).toEqual([]);
    expect(notice()?.textContent).toContain('Setup is not finished on');
  });

  it('when one notice goes and the next machine one comes, a quick second pointer press does not close both', async () => {
    const b = machineClient(B, 'fails');
    const C = `fy_daemon_${'c'.repeat(43)}`;
    const c = machineClient(C, 'fails');
    const { harness } = await open([], '/', false, 30);
    await pairNow(
      harness,
      [B, C],
      [fakeReachRow({ daemon: B, client: b.client }), fakeReachRow({ daemon: C, client: c.client })],
    );
    const dismiss = () => must(notice(), 'the notice').querySelector<HTMLButtonElement>('[data-setup-unread-dismiss]');
    const tap = () =>
      interact(() => {
        dismiss()?.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
    pass(600);
    await tap();
    // The next machine's notice is in the same place; a second tap straight after is the one meant for the first.
    expect(notice()).not.toBeNull();
    await tap();
    expect(notice()).not.toBeNull();
    pass(600);
    await tap();
    expect(notice()).toBeNull();
  });

  it('unmounting while a read is out opens nothing and throws nothing; a late answer after the 15 s wait is not heard', async () => {
    const slow = heldMachine(B);
    const { harness, went } = await open([], '/', false, 30);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: slow.client })]);
    await pressRetry();
    // No answer inside the wait: the read failed, the notice is back; the answer that comes later is ignored.
    await until(() => notice() !== null && notice()?.querySelector('[data-setup-unread-trying]') === null);
    expect(notice()?.querySelector('[data-setup-unread-retry]')).not.toBeNull();
    slow.answer();
    await settle();
    expect(went).toEqual([]);
    await pressRetry();
    await view?.unmount();
    view = null;
    slow.answer();
    await settle();
    expect(went).toEqual([]);
  });

  it('a machine that reads fine says nothing', async () => {
    const b = machineClient(B, 'done');
    const { harness } = await open([]);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client })]);
    expect(notice()).toBeNull();
  });

  it('reads no locked machine (nothing may prompt)', async () => {
    const b = machineClient(B, 'pending');
    const { harness, went } = await open([]);
    await pairNow(harness, [B], [fakeReachRow({ daemon: B, client: b.client, locked: true })]);
    expect(b.calls).toEqual([]);
    expect(went).toEqual([]);
  });
});

describe('V-B43 unlocking a known machine with unfinished setup reopens the setup rail', () => {
  const unlockKnown = async (state: 'pending' | 'found', setUp = false) => {
    const a = machineClient(A, state, setUp);
    const { harness, went, replaced } = await open([A]);
    // The machine is known and locked when the view draws: nothing may prompt, nothing is read.
    await interact(() => harness.setRows([fakeReachRow({ daemon: A, client: a.client, locked: true })]));
    await settle();
    expect(a.calls).toEqual([]);
    await interact(() => harness.setRows([fakeReachRow({ daemon: A, client: a.client })]));
    await settle();
    return { a, harness, went, replaced };
  };

  it('opens the steps page when a known machine is unlocked and its setup is unfinished, once', async () => {
    const { a, harness, went, replaced } = await unlockKnown('pending');
    expect(went).toEqual([`/d/${A}/onboarding/setup?phase=daemon&journey=add-daemon`]);
    expect(replaced).toEqual([true]);
    await interact(() => harness.setRows([fakeReachRow({ daemon: A, client: a.client })]));
    await settle();
    expect(went).toHaveLength(1);
    expect(a.calls).toEqual(['GET /v1/onboarding']);
  });

  it('does not reopen when the known machine has finished its setup', async () => {
    const { a, went } = await unlockKnown('found');
    expect(a.calls).toEqual(['GET /v1/onboarding']);
    expect(went).toEqual([]);
  });

  it('does not reopen a finished setup an upgrade gave a new Ready step', async () => {
    const a = machineClient(A, 'finished-with-new-ready');
    const { harness, went } = await open([A]);
    await interact(() => harness.setRows([fakeReachRow({ daemon: A, client: a.client, locked: true })]));
    await settle();
    await interact(() => harness.setRows([fakeReachRow({ daemon: A, client: a.client })]));
    await settle();
    expect(went).toEqual([]);
  });
});

describe('C59 O8-13 project setup left unfinished resumes on a relaunch, without taking a fresh pairing over', () => {
  const flowOf = (daemon: string) => `/d/${daemon}/onboarding/setup?phase=daemon&journey=add-daemon`;
  beforeEach(() => {
    window.localStorage.clear();
    markProjectSetupShown(browserLedgerStorage(), B, instantFromEpochMs(1_700_000_000_000));
  });
  afterEach(() => window.localStorage.clear());

  it('a multi-machine device opened at A resumes the project setup it left unfinished on B', async () => {
    const a = machineClient(A, 'done');
    const b = machineClient(B, 'done');
    const { harness, went, replaced } = await open([A, B], `/d/${A}`);
    await pairNow(
      harness,
      [A, B],
      [fakeReachRow({ daemon: A, client: a.client }), fakeReachRow({ daemon: B, client: b.client })],
    );
    // The stub navigate never moves the router, so the decision is repeated on the list change; the real one stops on the flow.
    expect([...new Set(went)]).toEqual([flowOf(B)]);
    expect(replaced.every(value => value === true)).toBe(true);
  });

  it('a machine just paired and landed on keeps its own steps page: setup left unfinished on an older machine does not take it over', async () => {
    const a = machineClient(A, 'pending');
    const b = machineClient(B, 'done');
    const { harness, went } = await open([B, A], `/d/${A}`, true);
    await pairNow(
      harness,
      [B, A],
      [fakeReachRow({ daemon: B, client: b.client }), fakeReachRow({ daemon: A, client: a.client })],
    );
    expect(went).toEqual([flowOf(A)]);
  });
});

describe('a setup that went to the ferret with steps not saved', () => {
  afterEach(() => leaveNotSaved(A, new Map()));
  const line = (): HTMLElement | null => view?.container.querySelector('[data-setup-unread="unsaved"]') ?? null;
  const left = (...names: string[]) => leaveNotSaved(A, new Map(names.map(name => [name.toLowerCase(), name])));

  it('says which in one line on the page the person is on, and takes back what the machine saved after all', async () => {
    const { went } = await open([A], `/d/${A}/ferrets/f1/chat`);
    expect(line()).toBeNull();
    await interact(() => left('Lessons', 'Shells'));
    expect(line()?.querySelector('p')?.textContent).toMatch(
      /^Setup steps not saved on .+: Lessons, Shells\. They keep their current settings\.$/,
    );
    await interact(() => nowSaved(A, 'shells'));
    expect(line()?.querySelector('p')?.textContent).toMatch(/: Lessons\. It keeps its current setting\.$/);
    pass(1_000);
    await interact(() => line()?.querySelector<HTMLButtonElement>('[data-setup-unread-open]')?.click());
    expect(went).toEqual([`/d/${A}/onboarding/setup?phase=daemon&journey=add-daemon`]);
    await interact(() => nowSaved(A, 'lessons'));
    expect(line()).toBeNull();
  });

  it('counts what is past three names, and Dismiss lets it go', async () => {
    await open([A], `/d/${A}/ferrets/f1/chat`);
    await interact(() => left('One', 'Two', 'Three', 'Four', 'Five'));
    expect(line()?.textContent).toContain('One, Two, Three and 2 more.');
    pass(1_000);
    await interact(() => line()?.querySelector<HTMLButtonElement>('[data-setup-unread-dismiss]')?.click());
    expect(line()).toBeNull();
  });

  it('is not said on that machine’s own setup page, nor for a machine that is gone', async () => {
    left('Lessons');
    await open([B], `/d/${B}/ferrets/f1/chat`);
    expect(line()).toBeNull();
    await view?.unmount();
    await open([A], `/d/${A}/onboarding/setup`);
    expect(line()).toBeNull();
  });
});
