/**
 * The `ferret-why` panel on `ferret.toolbar` (Surfaces S4): a stopped ferret says who stopped it, a running one says its
 * ladder step, anything else draws nothing. Mounted through the built half over a scripted daemon client.
 */
import { ARRIVING, arrived, interact, type Mounted, mount } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { afterEach, describe, expect, it } from 'bun:test';
import { createElement, Suspense } from 'react';
import app from '../../../app/index.ts';
import { readFerretWhy } from '../../../app/features/warden/use-ferret-why.ts';
import manifest from '../../../manifest.ts';
import { wardenStatus } from '../../support/app/warden.ts';

const MINE = 'mvuc7tsf-0c3d50df';
const OTHER = 'mvuc7tsg-11111111';

const ferret = (id: string, state: string) => ({
  id,
  name: 'denisha',
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/work/a',
  state,
  createdAt: '2026-11-07T00:00:00.000Z',
  stateAt: '2026-11-07T00:00:00.000Z',
});

interface Scripted extends PluginClient {
  readonly calls: { readonly route: string; readonly params?: unknown }[];
}

const daemon = (answers: Readonly<Record<string, unknown>>): Scripted => {
  const calls: Scripted['calls'][number][] = [];
  return {
    calls,
    call: async (route: string, init?: { readonly params?: unknown }) => {
      calls.push({ route, ...(init?.params === undefined ? {} : { params: init.params }) });
      if (!(route in answers)) throw new Error(`no route ${route}`);
      const answer = answers[route];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    subscribe: () => () => undefined,
  } as unknown as Scripted;
};

const causes = (actor: Record<string, unknown>, reason: string) => ({
  causes: [
    { at: '2026-12-19T10:00:00.000Z', act: 'start', actor: { kind: 'owner' }, reason: 'first launch', bootId: 'b' },
    { at: '2026-12-19T11:00:00.000Z', act: 'stop', actor, reason, bootId: 'b' },
  ],
});

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const draw = async (client: PluginClient, subject = MINE): Promise<HTMLElement> => {
  const panel = app.build?.({ manifest, client })?.panels['ferret-why'];
  view = await mount(
    createElement(Suspense, { fallback: ARRIVING }, createElement(panel as never, { subject } satisfies PanelProps)),
  );
  await arrived(view, 'the ferret-why panel');
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
  return view.container;
};

const status = (ladder: unknown) => ({ ...wardenStatus(), ladder });

describe('the ferret-why panel', () => {
  it('is declared on ferret.toolbar, after Ferrets’ own status', () => {
    expect(manifest.ui?.panels?.find(entry => entry.id === 'ferret-why')).toMatchObject({
      slot: 'ferret.toolbar',
      order: 21,
    });
  });

  it('says "Stopped by you" for a ferret the owner stopped, and reads only that ferret’s causes', async () => {
    const client = daemon({
      'GET /v1/ferrets/:ferretId': ferret(MINE, 'stopped'),
      'GET /v1/ferrets/:ferretId/causes': causes({ kind: 'owner' }, 'stopping for the night'),
    });
    const root = await draw(client);
    expect(root.querySelector('[data-warden-why]')?.getAttribute('data-stopped-by')).toBe('owner');
    expect(root.textContent).toBe('Stopped by you');
    expect(client.calls.find(call => call.route.endsWith('/causes'))?.params).toEqual({ ferretId: MINE });
    expect(client.calls.some(call => call.route === 'GET /v1/warden/status')).toBe(false);
  });

  it('asks for the one ferret it is about and never for the list of them all, which grows with the machine', async () => {
    const client = daemon({
      'GET /v1/ferrets/:ferretId': ferret(MINE, 'working'),
      'GET /v1/warden/status': status([{ ferret: MINE, step: 'checking' }]),
    });
    await draw(client);
    expect(client.calls.map(call => call.route)).toEqual(['GET /v1/ferrets/:ferretId', 'GET /v1/warden/status']);
    expect(client.calls[0]?.params).toEqual({ ferretId: MINE });
  });

  it('says "Finished" for a ferret that ended on its own word, not "another ferret"', async () => {
    const root = await draw(
      daemon({
        'GET /v1/ferrets/:ferretId': ferret(MINE, 'stopped'),
        'GET /v1/ferrets/:ferretId/causes': causes({ kind: 'ferret', id: MINE }, 'all done'),
      }),
    );
    expect(root.querySelector('[data-warden-why]')?.getAttribute('data-stopped-by')).toBe('self');
    expect(root.textContent).toBe('Finished');
  });

  it('says "Stopped by its lead" when the ferret that started it stopped it', async () => {
    const root = await draw(
      daemon({
        'GET /v1/ferrets/:ferretId': { ...ferret(MINE, 'stopped'), role: 'helper', parent: OTHER },
        'GET /v1/ferrets/:ferretId/causes': causes({ kind: 'ferret', id: OTHER }, 'wrapped up'),
      }),
    );
    expect(root.textContent).toBe('Stopped by its lead');
  });

  it('says why the Warden stopped it', async () => {
    const root = await draw(
      daemon({
        'GET /v1/ferrets/:ferretId': ferret(MINE, 'stopped'),
        'GET /v1/ferrets/:ferretId/causes': causes({ kind: 'warden' }, 'no answer after a nudge and an interrupt'),
      }),
    );
    expect(root.querySelector('[data-warden-why]')?.getAttribute('data-stopped-by')).toBe('warden');
    expect(root.textContent).toBe('Stopped by the Warden: no answer after a nudge and an interrupt');
  });

  it.each([
    ['checking', 'Checking'],
    ['nudged', 'Nudged'],
    ['interrupted', 'Interrupted'],
  ])('says the live ladder step "%s" for a running ferret', async (step, word) => {
    const root = await draw(
      daemon({
        'GET /v1/ferrets/:ferretId': ferret(MINE, 'working'),
        'GET /v1/warden/status': status([
          { ferret: OTHER, step: 'interrupted' },
          { ferret: MINE, step },
        ]),
      }),
    );
    expect(root.querySelector('[data-warden-why]')?.getAttribute('data-warden-why')).toBe(step);
    expect(root.textContent).toContain(word);
  });

  it('draws nothing for a running ferret on no step, a ferret that was never stopped, or a failed read', async () => {
    expect(
      (
        await draw(
          daemon({ 'GET /v1/ferrets/:ferretId': ferret(MINE, 'working'), 'GET /v1/warden/status': status([]) }),
        )
      ).textContent,
    ).toBe('');
    await view?.unmount();
    expect(
      (
        await draw(
          daemon({
            'GET /v1/ferrets/:ferretId': ferret(MINE, 'stopped'),
            'GET /v1/ferrets/:ferretId/causes': { causes: [] },
          }),
        )
      ).textContent,
    ).toBe('');
    await view?.unmount();
    expect((await draw(daemon({ 'GET /v1/ferrets/:ferretId': new Error('refused') }))).textContent).toBe('');
  });

  it('reads an older daemon (no ladder field) as no step', async () => {
    expect(
      await readFerretWhy(
        daemon({ 'GET /v1/ferrets/:ferretId': ferret(MINE, 'working'), 'GET /v1/warden/status': wardenStatus() }),
        MINE,
      ),
    ).toBeNull();
    const gone = Object.assign(new Error('no ferret'), { status: 404 });
    expect(await readFerretWhy(daemon({ 'GET /v1/ferrets/:ferretId': gone }), MINE)).toBeNull();
  });

  it('is plain status text, never a chip: no Badge element inside it, stopped or checking', async () => {
    const stopped = await draw(
      daemon({
        'GET /v1/ferrets/:ferretId': ferret(MINE, 'stopped'),
        'GET /v1/ferrets/:ferretId/causes': causes({ kind: 'warden' }, 'no answer after a nudge'),
      }),
    );
    expect(stopped.querySelector('[data-stopped-by="warden"]')).not.toBeNull();
    expect(stopped.querySelector('.kt-badge, [data-tone]'), 'no chip when the Warden stopped it').toBeNull();
    await view?.unmount();
    const checking = await draw(
      daemon({
        'GET /v1/ferrets/:ferretId': ferret(MINE, 'working'),
        'GET /v1/warden/status': status([{ ferret: MINE, step: 'checking' }]),
      }),
    );
    expect(checking.querySelector('[data-warden-why="checking"]')).not.toBeNull();
    expect(checking.querySelector('.kt-badge, [data-tone]'), 'no chip while it is checking').toBeNull();
  });

  it('draws nothing without a subject', async () => {
    expect((await draw(daemon({}), '')).textContent).toBe('');
  });
});
