/** The app half the shell builds: every screen and the Settings tab are lazy chunks, drawn inside Suspense as the shell draws them. */
import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent, Suspense } from 'react';
import app from '../../../app/index.ts';
import { loopsRuntimeOf } from '../../../app/lib/loops-runtime.ts';
import manifest from '../../../manifest.ts';
import { headerOf, listAnswer, Refused, scriptedClient } from '../../support/app-fixtures.ts';

const { client } = scriptedClient({ 'GET /v1/loops': listAnswer() });
const half = app.build?.({ manifest, client: client as PluginClient });

beforeAll(async () => {
  await import('../../../app/views/surfaces.tsx');
}, 60_000);

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

describe('the half', () => {
  it('declares every screen the manifest declares, and the loops Settings tab', () => {
    expect(Object.keys(half?.screens ?? {}).sort()).toEqual((manifest.ui?.screens ?? []).map(entry => entry.id).sort());
    expect(Object.keys(half?.settings ?? {})).toEqual(['loops']);
    expect(manifest.ui?.screens?.map(entry => entry.path)).toEqual([
      'loops',
      'loop/:id',
      'loop-runs/:id',
      'loop-new',
      'loop-edit/:id',
      'loop-settings/:project',
    ]);
  });

  it('draws the list from the lazy chunk', async () => {
    view = await mount(
      createElement(
        Suspense,
        { fallback: null },
        createElement(half?.screens.loops as FunctionComponent<{ readonly params: object }>, { params: {} }),
      ),
    );
    const root = view.container;
    await settleUntil(
      () => (root.textContent ?? '').includes('Review rounds'),
      () => `drew: ${root.textContent ?? ''}`,
      interact,
    );
  });
});

describe('the real runtime', () => {
  const originalTimeout = globalThis.setTimeout;
  afterAll(() => {
    globalThis.setTimeout = originalTimeout;
  });

  it('presses through the daemon client with a fresh request id, and waits by timer when the link is down', async () => {
    let attempts = 0;
    const seen: string[] = [];
    const { client: flaky } = scriptedClient({
      'POST /v1/loops/:loopId/run': (init: Record<string, unknown> | undefined) => {
        attempts += 1;
        seen.push(headerOf(init));
        return attempts === 1 ? new Refused(0, 'offline') : { id: 'L1', runId: 'L1:r1' };
      },
    });
    const timers = spyOn(globalThis, 'setTimeout').mockImplementation(((handler: () => void) => {
      handler();
      return 0 as never;
    }) as never);
    const runtime = loopsRuntimeOf(flaky as PluginClient);
    runtime.outbox.press('L1', 'run');
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    timers.mockRestore();
    expect(runtime.outbox.entries()[0]?.state).toBe('sent');
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1] ?? 'x');
    expect(seen[0]).toMatch(/^[0-9a-f-]{36}$/u);
  });
});
