/** U16: Actions offers a move to an available target, or source-only recovery when none is available. */
import { afterEach, describe, expect, it } from 'bun:test';
import type { FC, ReactNode } from 'react';
import { ScreenHrefProvider, type ScreenHrefOf } from '@ferretry/app';
import {
  deviceViewHarness,
  ensureDom,
  interact,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
} from '@ferretry/app/testing';
import type { ActionsRowOffer } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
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
