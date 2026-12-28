/** U16: Actions offers a move to an available target, or source-only recovery when none is available. */
import { afterEach, describe, expect, it } from 'bun:test';
import { act, type FC, type ReactNode } from 'react';
import {
  type DaemonReach,
  ScreenHrefProvider,
  type ScreenHrefOf,
  UnsavedChangesGuard,
  useReportUnsaved,
} from '@ferretry/app';
import {
  deviceViewHarness,
  dialogSeen,
  ensureDom,
  focusBackOnMenuButton,
  interact,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
  pressKey,
  RouterProvider,
  runMenuRow,
  settleUntil,
  ShuttingMenu,
} from '@ferretry/app/testing';
import type { ActionsRowOffer } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { MoveMachine } from '../../../app/features/move-machine.tsx';
import { createMovedStore } from '../../../app/lib/moved-store.ts';
import type { MovedStore } from '../../../app/lib/moved-store.ts';
import { MovedDocumentSchema } from '../../../contract/index.ts';
import { createMoveMachineRowPanel, offersMove } from '../../../app/slots/move-machine-row.tsx';
import { fakeReachRow } from '@ferretry/app/testing';

ensureDom();

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

/** The addresses of plugin screens where a test has no shell. */
function Hrefs({ hrefs, children }: { readonly hrefs: ScreenHrefOf | undefined; readonly children: ReactNode }) {
  return hrefs === undefined ? <>{children}</> : <ScreenHrefProvider href={hrefs}>{children}</ScreenHrefProvider>;
}

const client = { call: async () => ({ moved: {} }) } as unknown as PluginClient;

async function mountRow(
  daemons: readonly string[],
  canControl = true,
  refused?: string,
  capability = 'fleet',
  store = createMovedStore(client),
  hrefs?: ScreenHrefOf,
) {
  noteClientDaemon(client, 'alpha');
  const harness = deviceViewHarness({ plugin: 'relocate', fragments: [] });
  harness.setRows(
    daemons.map(daemon => ({
      ...fakeReachRow({ daemon, client, machine: `${daemon}-box` }),
      ...(daemon === refused
        ? {
            authority: (asked: string) =>
              asked === capability
                ? { kind: 'refused' as const, refusal: 'device-not-granted' as const }
                : { kind: 'open' as const },
          }
        : {}),
    })),
  );
  const offers: (readonly [string, ActionsRowOffer | null])[] = [];
  const Panel = createMoveMachineRowPanel(client, store) as unknown as FC<Record<string, unknown>>;
  await interact(async () => {
    mounted = await mount(
      <harness.Harness place="daemon">
        <Hrefs hrefs={hrefs}>
          <Panel
            ferret="f1"
            name="Marin"
            canControl={canControl}
            offer={(id: string, row: ActionsRowOffer | null) => offers.push([id, row])}
          />
        </Hrefs>
      </harness.Harness>,
    );
  });
  return offers;
}

describe('a ferret that moved away', () => {
  const BETA = `fy_daemon_${'B'.repeat(43)}`;
  const hrefs = (daemon: string, _plugin: string, _screen: string, params?: Readonly<Record<string, string>>) =>
    `/d/${daemon}/chat/${params?.ferret ?? ''}`;
  const movedStore = (): MovedStore => {
    const ledger = MovedDocumentSchema.parse({
      moved: { f1: { daemonId: BETA, ferretId: 'g9', at: '2026-11-27T00:00:00.000Z' } },
    });
    return { snapshot: () => ledger, subscribe: () => () => undefined, refresh: async () => undefined };
  };
  it('offers "Open on <machine>" as a row of the ⋯ menu, the way there that is always reachable', async () => {
    const offers = await mountRow(['alpha', BETA], true, undefined, 'fleet', movedStore(), hrefs);
    const open = offers.filter(([id]) => id === 'open-moved').at(-1)?.[1];
    expect(open?.label).toBe(`Open on ${BETA}-box`);
    expect(open?.kind).toBe('run');
  });
  it('"Open on <machine>" goes through the router, asks before leaving unsaved words, and Stay keeps them', async () => {
    function Dirty() {
      useReportUnsaved(true);
      return <p>typed words</p>;
    }
    const harness = deviceViewHarness({ plugin: 'relocate', fragments: [] });
    noteClientDaemon(client, 'alpha');
    harness.setRows([
      { ...fakeReachRow({ daemon: 'alpha', client, machine: 'alpha-box' }) },
      { ...fakeReachRow({ daemon: BETA, client, machine: `${BETA}-box` }) },
    ]);
    const offers: (readonly [string, ActionsRowOffer | null])[] = [];
    const Panel = createMoveMachineRowPanel(client, movedStore()) as unknown as FC<Record<string, unknown>>;
    window.history.pushState({}, '', '/');
    await interact(async () => {
      mounted = await mount(
        <harness.Harness place="daemon">
          <RouterProvider>
            <UnsavedChangesGuard>
              <Dirty />
              <ScreenHrefProvider href={hrefs}>
                <Panel
                  ferret="f1"
                  name="Marin"
                  canControl
                  offer={(id: string, row: ActionsRowOffer | null) => offers.push([id, row])}
                />
              </ScreenHrefProvider>
            </UnsavedChangesGuard>
          </RouterProvider>
        </harness.Harness>,
      );
    });
    const open = offers.filter(([id]) => id === 'open-moved').at(-1)?.[1];
    if (open?.kind !== 'run') throw new Error('no run row');
    const press = async (word: string) =>
      act(async () => {
        [...document.body.querySelectorAll<HTMLElement>('button')].find(b => b.textContent === word)?.click();
      });
    await act(async () => open.run());
    expect(document.body.textContent).toContain('Leave without saving?');
    expect(window.location.pathname, 'nothing left yet').toBe('/');
    await press('Stay');
    expect(window.location.pathname).toBe('/');
    await act(async () => open.run());
    await press('Leave');
    expect(window.location.pathname).toBe('/d/' + BETA + '/chat/g9');
  });
  it('draws the mark in a fleet row as text only: a link on a clipped line would be a focusable nobody can see', async () => {
    noteClientDaemon(client, 'alpha');
    const harness = deviceViewHarness({ plugin: 'relocate', fragments: [] });
    harness.setRows([
      { ...fakeReachRow({ daemon: 'alpha', client, machine: 'alpha-box' }) },
      { ...fakeReachRow({ daemon: BETA, client, machine: 'beta-box' }) },
    ]);
    const { MovedMark } = await import('../../../app/features/moved-mark.tsx');
    await interact(async () => {
      mounted = await mount(
        <harness.Harness place="daemon">
          <MovedMark ferret="f1" inRow store={movedStore()} />
        </harness.Harness>,
      );
    });
    const mark = must(document.querySelector('[data-moved-to]'), 'the mark');
    expect(mark.tagName).toBe('SPAN');
    expect(document.querySelector('a')).toBeNull();
    // An icon whose accessible name is the words, and the words apart: the line hides the words where they do not fit and the icon stays.
    expect(mark.getAttribute('role')).toBe('img');
    expect(mark.getAttribute('aria-label')).toContain('Moved to beta-box');
    expect(document.querySelector('[data-moved-to-text]')?.textContent).toBe('Moved to beta-box');
  });
});

describe('the move-machine row', () => {
  it('keeps the open move dialog mounted when its ledger becomes a stub, until Close is pressed', async () => {
    let ledger = MovedDocumentSchema.parse({ moved: {} });
    const listeners = new Set<() => void>();
    const store: MovedStore = {
      snapshot: () => ledger,
      subscribe: listener => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      refresh: async () => undefined,
    };
    const offers = await mountRow(['alpha', 'beta'], true, undefined, 'fleet', store);
    await interact(async () => {
      await must(offers.at(-1)?.[1], 'move row').run();
    });
    const original = must(document.querySelector('[data-move-machine]'), 'open move dialog');
    await interact(async () => {
      ledger = MovedDocumentSchema.parse({
        moved: {
          f1: {
            daemonId: `fy_daemon_${'B'.repeat(43)}`,
            ferretId: 'g9',
            at: '2026-11-27T00:00:00.000Z',
          },
        },
      });
      for (const listener of listeners) listener();
    });
    expect(document.querySelector('[data-move-machine]')).toBe(original);
    expect(offers.at(-1)).toEqual(['move-machine', null]);
    await interact(async () => {
      must(original.querySelector<HTMLButtonElement>('button[aria-label="Close"]'), 'Close').click();
    });
    expect(document.querySelector('[data-move-machine]')).toBeNull();
    expect(document.querySelector('[data-moved-to]')?.textContent).toContain('Moved to another machine');
    expect(document.querySelector('[data-moved-to]')?.textContent).not.toContain('fy_daemon_');
  });
  it('is seen and has the focus once the menu it was run from is shut; X and Escape give the focus back', async () => {
    noteClientDaemon(client, 'alpha');
    const harness = deviceViewHarness({ plugin: 'relocate', fragments: [] });
    harness.setRows([{ ...fakeReachRow({ daemon: 'alpha', client, machine: 'alpha-box' }) }]);
    const offers: (ActionsRowOffer | null)[] = [];
    const Panel = createMoveMachineRowPanel(client, createMovedStore(client)) as unknown as FC<Record<string, unknown>>;
    const offer = (id: string, row: ActionsRowOffer | null) => void (id === 'move-machine' && offers.push(row));
    await interact(async () => {
      mounted = await mount(
        <harness.Harness place="daemon">
          <ShuttingMenu>
            <Panel canControl ferret="f1" name="Marin" offer={offer} />
          </ShuttingMenu>
        </harness.Harness>,
      );
    });
    for (const leave of [
      () => must(document.querySelector<HTMLElement>('[data-move-machine] header button'), 'X').click(),
      () => pressKey(document, 'Escape'),
    ]) {
      await runMenuRow(() => must(offers.at(-1), 'the row').run());
      expect(dialogSeen('[data-move-machine]')).toEqual({ seen: true, focused: true });
      await interact(leave);
      expect(document.querySelector('[data-move-machine]')).toBeNull();
      expect(focusBackOnMenuButton()).toBe(true);
    }
  });
  it('B5-24 Check for an interrupted move shows it is working while the machine answers, and a second press asks once', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    const asked: string[] = [];
    const slow = {
      call: async (route: string) => {
        asked.push(route);
        await gate;
        return { held: false };
      },
    } as unknown as PluginClient;
    noteClientDaemon(slow, 'alpha');
    const harness = deviceViewHarness({ plugin: 'relocate', fragments: [] });
    harness.setRows([{ ...fakeReachRow({ daemon: 'alpha', client: slow, machine: 'alpha-box' }) }]);
    const offers: (readonly [string, ActionsRowOffer | null])[] = [];
    const Panel = createMoveMachineRowPanel(slow, createMovedStore(slow)) as unknown as FC<Record<string, unknown>>;
    await interact(async () => {
      mounted = await mount(
        <harness.Harness place="daemon">
          <Panel
            ferret="f1"
            name="Marin"
            canControl
            offer={(id: string, row: ActionsRowOffer | null) => offers.push([id, row])}
          />
        </harness.Harness>,
      );
    });
    await interact(async () => {
      await must(offers.at(-1)?.[1], 'recovery row').run();
    });
    const check = () =>
      must(
        [...document.querySelectorAll('button')].find(node => node.textContent?.startsWith('Check')),
        'the check button',
      );
    await interact(async () => check().click());
    expect(check().getAttribute('aria-busy')).toBe('true');
    expect(check().disabled).toBe(true);
    await interact(async () => check().click());
    expect(asked.filter(route => route.includes('held'))).toHaveLength(1);
    await interact(async () => {
      release();
      await gate;
    });
    expect(check().getAttribute('aria-busy')).toBeNull();
  });

  it('is offered to a controlling caller with a source, including source-only recovery', () => {
    expect(offersMove(true, 2)).toBe(true);
    expect(offersMove(true, 1)).toBe(true);
    expect(offersMove(true, 0)).toBe(false);
    expect(offersMove(false, 3)).toBe(false);
  });

  it('says recovery plainly, and opens recovery only, when this is the only paired machine', async () => {
    const offers = await mountRow(['alpha']);
    const row = must(offers.at(-1)?.[1], 'recovery row');
    expect(row).toMatchObject({
      id: 'move-machine',
      label: 'Check for an interrupted move…',
      group: 'move',
      kind: 'run',
    });
    await interact(async () => {
      await row.run();
    });
    expect(document.querySelector('[data-move-step="pick"]')?.textContent).toContain('No other machine is available');
    expect(document.querySelector('[role="radiogroup"]')).toBeNull();
    expect(document.querySelector('[data-move-release]')).toBeNull();
  });

  it('is offered, in the move group, when a second machine is paired, and opens the picker from run', async () => {
    const offers = await mountRow(['alpha', 'beta']);
    const row = must(offers.at(-1)?.[1], 'the row');
    expect(row).toMatchObject({ id: 'move-machine', label: 'Move to another machine…', group: 'move', kind: 'run' });
    expect(document.body.querySelector('[data-move-machine]')).toBeNull();
    await interact(async () => {
      await row.run();
    });
    const dialog = must(document.body.querySelector('[data-move-machine]'), 'the dialog');
    expect(dialog.querySelector('[data-move-step="pick"]')).not.toBeNull();
    expect(dialog.textContent).toContain('beta-box');
    // the machine it is on is not a place to move to
    expect(dialog.querySelector('[role="radiogroup"]')?.textContent).not.toContain('alpha-box');
    expect(dialog.querySelector('[data-move-release]')).toBeNull();
  });

  it('is withdrawn for a caller who may not control the ferret, even with two machines', async () => {
    const offers = await mountRow(['alpha', 'beta'], false);
    expect(offers.some(([, row]) => row !== null)).toBe(false);
  });

  for (const capability of ['fleet', 'filesystem'])
    it(`reads source ${capability} authority even when the host defaults canControl to true`, async () => {
      const offers = await mountRow(['alpha', 'beta'], true, 'alpha', capability);
      expect(offers.some(([, row]) => row !== null)).toBe(false);
    });

  for (const capability of ['fleet', 'filesystem'])
    it(`excludes a target whose ${capability} authority refuses the move`, async () => {
      const offers = await mountRow(['alpha', 'beta'], true, 'beta', capability);
      const row = must(offers.at(-1)?.[1], 'recovery row');
      expect(row.label).toBe('Check for an interrupted move…');
      await interact(async () => {
        await row.run();
      });
      expect(document.querySelector('[role="radiogroup"]')).toBeNull();
    });
});

// ── The move dialog's recovery and in-flight behaviour, against two scripted machines (no network, no passkey) ──
const SOURCE = `fy_daemon_${'A'.repeat(43)}`;
const TARGET = `fy_daemon_${'B'.repeat(43)}`;
const OFFER = {
  v: 1,
  offerId: `fy_relocate_offer_${'o'.repeat(22)}`,
  daemonId: TARGET,
  identityKey: 'AAAA',
  publicKey: 'AAAA',
  expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
  signature: 'AAAA',
};
const PREFLIGHT = {
  ok: true,
  refusals: [],
  moves: [{ id: 'turns', label: 'Every turn document it was given' }],
  stays: [{ id: 'jobs', label: 'Background jobs and terminals' }],
  files: 14,
  bytes: 183_000,
  largest: [],
  needs: {
    harness: 'claude-code',
    runtime: 'claude-default',
    remote: 'https://example.invalid/acme/project.git',
    secrets: [],
  },
  ignored: ['.env'],
  withheld: [],
  branch: 'feature/handoff',
  head: 'a'.repeat(40),
};
const EXPORT = {
  exportId: `fy_relocate_export_${'e'.repeat(22)}`,
  header: {
    v: 1,
    offerId: OFFER.offerId,
    sourceDaemonId: SOURCE,
    identityKey: 'AAAA',
    signature: 'AAAA',
    targetDaemonId: TARGET,
    expiresAt: OFFER.expiresAt,
    ephemeralKey: 'AAAA',
    chunks: 3,
    bytes: 183_000,
  },
};

interface WorldOptions {
  /** The ferret the source holds a half-finished move for (a different one than the dialog's is "another ferret's"). */
  readonly heldFor?: string;
  /** The source refuses the recovery read. */
  readonly deny?: boolean;
  /** The source asks for a passkey on its first act. */
  readonly stepUp?: boolean;
  /** The source does not answer the first completion. */
  readonly unconfirmed?: boolean;
  /** The first chunk never arrives until `finish()`. */
  readonly holdChunk?: boolean;
  /** The target takes the ferret in but could not restore everything. */
  readonly recovery?: boolean;
}

/** Two scripted machines: what each was asked, and the one passkey prompt a test can accept or dismiss. */
function world(options: WorldOptions = {}) {
  const log = {
    held: [] as unknown[],
    releases: [] as unknown[],
    completions: 0,
    prompts: 0,
    ceremonies: 0,
  };
  let heldFor = options.heldFor;
  let confirmed = options.stepUp !== true;
  const gate: { accept: boolean; finish: () => void } = { accept: false, finish: () => undefined };
  const opened = new Promise<void>(resolve => (gate.finish = resolve));
  const source = {
    call: async (route: string, init?: { params?: Record<string, string>; body?: unknown }) => {
      if (route === 'GET /v1/relocate/:ferretId/held') {
        log.held.push(init?.params);
        if (options.deny === true) throw new Error('This device may not move ferrets on Desk.');
        return heldFor !== undefined && heldFor === init?.params?.ferretId
          ? { held: true, since: '2026-11-27T12:00:00.000Z' }
          : { held: false };
      }
      if (route === 'POST /v1/relocate/exports/release') {
        log.releases.push(init?.body);
        heldFor = undefined;
        return { state: 'stopped' };
      }
      if (route === 'POST /v1/relocate/:ferretId/preflight') return PREFLIGHT;
      if (route === 'POST /v1/relocate/:ferretId/export') return EXPORT;
      if (route === 'GET /v1/relocate/exports/:exportId/chunks/:index') {
        heldFor = 'f1';
        if (options.holdChunk === true && init?.params?.index === '0') await opened;
        return new Uint8Array([1, 2, 3]);
      }
      if (route === 'POST /v1/relocate/exports/:exportId/complete') {
        if (options.unconfirmed === true && log.completions++ === 0) throw new Error('Desk did not answer');
        heldFor = undefined;
        return {};
      }
      throw new Error(`unscripted source call ${route}`);
    },
  } as unknown as PluginClient;
  const target = {
    call: async (route: string) => {
      if (route === 'POST /v1/relocate/offers') return OFFER;
      if (route === 'POST /v1/relocate/offers/:offerId/preflight')
        return { ok: true, refusals: [], project: 'found', runtime: 'claude-default', missingSecrets: [] };
      if (route === 'POST /v1/relocate/offers/:offerId/begin')
        return { have: [], of: 3, endsAt: new Date(Date.now() + 10 * 60_000).toISOString() };
      if (route === 'PUT /v1/relocate/offers/:offerId/chunks/:index') return {};
      if (route === 'POST /v1/relocate/offers/:offerId/import')
        return {
          ferretId: 'g9',
          folder: '/work/project-feature-handoff-ab12',
          movedFrom: { daemonId: SOURCE, ferretId: 'f1' },
          ...(options.recovery === true
            ? {
                recovery: {
                  code: 'session_unrestored',
                  state: 'stopped',
                  message: 'Turns and attachments could not be restored.',
                },
              }
            : {}),
        };
      if (route === 'POST /v1/relocate/imports/:ferretId/start') return {};
      throw new Error(`unscripted target call ${route}`);
    },
  } as unknown as PluginClient;
  const from: DaemonReach = {
    ...fakeReachRow({ daemon: SOURCE, client: source, machine: 'Desk' }),
    // The shell's own step-up, scripted: a dismissed prompt answers `undefined`, a confirmed one runs the act.
    press: async <T,>(act: () => Promise<T>) => {
      if (!confirmed) {
        log.prompts += 1;
        if (!gate.accept) return undefined;
        confirmed = true;
        log.ceremonies += 1;
      }
      return await act();
    },
  };
  const to = fakeReachRow({ daemon: TARGET, client: target, machine: 'Laptop' });
  return { from, to, log, gate };
}

async function mountDialog(scene: ReturnType<typeof world>) {
  const closed = { count: 0 };
  const harness = deviceViewHarness({ plugin: 'relocate', fragments: [] });
  await interact(async () => {
    mounted = await mount(
      <harness.Harness place="daemon">
        <ScreenHrefProvider href={() => undefined}>
          <MoveMachine
            candidates={[scene.to]}
            ferret="f1"
            from={scene.from}
            name="Zoe"
            onClose={() => (closed.count += 1)}
            onMoved={() => undefined}
          />
        </ScreenHrefProvider>
      </harness.Harness>,
    );
  });
  return closed;
}

const buttonNamed = (label: string): HTMLButtonElement =>
  must(
    [...document.querySelectorAll('button')].find(node => node.textContent?.trim().startsWith(label)),
    `the ${label} button`,
  );
const pressButton = async (label: string) => await interact(async () => buttonNamed(label).click());
const settled = async (selector: string) =>
  await settleUntil(() => document.querySelector(selector) !== null, `${selector} to appear`, interact);
const closeButtons = () => [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="Close"]')];

describe('recovery of an interrupted move, in the dialog', () => {
  it('asks nothing on open; a dismissed passkey says so and releases nothing; a confirmed check releases this ferret once', async () => {
    const scene = world({ stepUp: true, heldFor: 'f1' });
    await mountDialog(scene);
    expect(scene.log).toMatchObject({ held: [], releases: [], prompts: 0, ceremonies: 0 });
    expect(document.querySelector('[data-move-release]')).toBeNull();

    await pressButton('Check for an interrupted move');
    await settleUntil(() => document.querySelector('[role="alert"]') !== null, 'the dismissed-passkey alert', interact);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Desk was not unlocked with your passkey');
    expect(scene.log).toMatchObject({ held: [], releases: [], prompts: 1, ceremonies: 0 });
    expect(document.querySelector('[data-move-release]')).toBeNull();

    scene.gate.accept = true;
    await pressButton('Check for an interrupted move');
    await settled('[data-move-release]');
    expect(scene.log).toMatchObject({ held: [{ ferretId: 'f1' }], releases: [], ceremonies: 1 });

    await pressButton('Release this move on Desk');
    await settleUntil(
      () => document.querySelector('[data-move-release]')?.textContent?.includes('Its move slot is free') === true,
      'the release receipt',
      interact,
    );
    expect(scene.log.releases).toEqual([{ ferretId: 'f1' }]);
  });

  for (const [what, options, said] of [
    ['a refused read', { deny: true }, 'Desk: This device may not move ferrets on Desk.'],
    ['another ferret’s hold', { heldFor: 'other-ferret' }, 'Desk has no interrupted move for Zoe.'],
  ] as const)
    it(`shows ${what} and never offers Release`, async () => {
      const scene = world(options);
      await mountDialog(scene);
      await pressButton('Check for an interrupted move');
      await settleUntil(
        () => document.querySelector('[role="alert"], [role="status"]')?.textContent?.includes(said) === true,
        said,
        interact,
      );
      expect(scene.log.held).toEqual([{ ferretId: 'f1' }]);
      expect(document.querySelector('[data-move-release]')).toBeNull();
      expect(scene.log.releases).toEqual([]);
    });

  it('a released, unconfirmed move disables Release and withdraws Retry, and still says stopped', async () => {
    const scene = world({ unconfirmed: true });
    await mountDialog(scene);
    await pressButton('Check what would move');
    await settled('[data-move-step="review"]');
    await pressButton('Move to Laptop');
    await settled('[data-move-recovery]');
    expect(document.querySelector('[data-move-step="done"]')?.textContent).toContain('Moved, not started');
    expect(buttonNamed('Retry completion and start').disabled).toBe(false);

    await pressButton('Release this move on Desk');
    await settleUntil(
      () => document.querySelector('[data-move-release]')?.textContent?.includes('Its move slot is free') === true,
      'the release receipt',
      interact,
    );
    expect([...document.querySelectorAll('button')].some(node => node.textContent?.includes('Retry completion'))).toBe(
      false,
    );
    expect(document.querySelector('[data-move-step="done"]')?.textContent).toContain('stopped on Laptop');
    expect(buttonNamed('Release this move on Desk').disabled).toBe(true);
    expect(scene.log.releases).toEqual([{ ferretId: 'f1' }]);
  });

  it('keeps the dialog open and Close disabled while the move is in flight, then shows the recovery receipt in it', async () => {
    const scene = world({ holdChunk: true, recovery: true });
    const closed = await mountDialog(scene);
    await pressButton('Check what would move');
    await settled('[data-move-step="review"]');
    await pressButton('Move to Laptop');
    await settled('[data-move-step="moving"]');
    await settleUntil(
      () => document.querySelector('[data-step="carrying"]')?.getAttribute('data-state') === 'now',
      'the first chunk to be asked for',
      interact,
    );
    const dialog = must(document.querySelector('[data-move-machine]'), 'the dialog');
    await interact(async () => pressKey(dialog, 'Escape'));
    expect(document.querySelector('[data-move-machine]')).toBe(dialog);
    expect(closeButtons().length).toBeGreaterThan(0);
    expect(closeButtons().every(node => node.disabled)).toBe(true);
    await interact(async () => {
      for (const node of closeButtons()) node.click();
    });
    expect(closed.count).toBe(0);
    expect(dialog.textContent).toContain('Moving…');

    await interact(async () => scene.gate.finish());
    await settled('[data-move-recovery]');
    expect(document.querySelector('[data-move-machine]')).toBe(dialog);
    expect(document.querySelector('[data-move-recovery]')?.textContent).toContain(
      'Turns and attachments could not be restored.',
    );
    expect(closed.count).toBe(0);
  });
});
