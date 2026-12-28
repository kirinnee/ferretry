/**
 * Terminals' app half, parity with today's workspace surfaces (docs/design/rebuild-parity.tsv, owner `terminals`).
 *
 * The half the shell builds is mounted over a scripted client and the test reads what it drew: the Console panel (the
 * pane snapshot, S-0270), the phone key bar above it, and the Processes panel. The views' own behaviour is in the
 * ported suites beside this folder.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, mount, must } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent, Suspense, useState } from 'react';
import app from '../../../app/index.ts';
import manifest from '../../../manifest.ts';
import { ALL_PROCESSES } from '../../support/app/session-processes.ts';

type Mounted = Awaited<ReturnType<typeof mount>>;
const open: Mounted[] = [];
afterEach(async () => {
  for (const view of open.splice(0)) await view.unmount();
});

const calls: string[] = [];

/** happy-dom's own viewport switch: assigning `window.innerWidth` leaves an own property that shadows `setViewport` for every later file in the process. */
const setViewport = (width: number, height: number): void =>
  (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport(
    {
      width,
      height,
    },
  );

const scripted = (): PluginClient =>
  ({
    call: async (key: string): Promise<unknown> => {
      calls.push(key);
      if (key === 'GET /v1/ferrets/:ferretId/snapshot') return 'PANE-LINE-ONE\nPANE-LINE-TWO';
      if (key === 'GET /v1/ferrets/:ferretId/processes') return ALL_PROCESSES;
      throw new Error(`unscripted ${key}`);
    },
  }) as unknown as PluginClient;

const half = () => must(app.build?.({ manifest, client: scripted() }), 'the built half');

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

const shown = async (
  id: 'console' | 'processes' | 'terminals',
  subject = 'agent-session',
  extra: Readonly<Record<string, unknown>> = {},
): Promise<Mounted> => {
  const Panel = must(half().panels?.[id], `the ${id} panel`);
  const view = await mount(
    createElement(
      Suspense,
      { fallback: null },
      createElement(Panel as FunctionComponent<PanelProps>, { subject, ...extra }),
    ),
  );
  open.push(view);
  await settle();
  return view;
};

describe('the Terminals app half mounts the workspace surfaces today drew', () => {
  it('S-0270 the Console panel draws the ferret’s pane from the declared snapshot route', async () => {
    expect(manifest.ui?.panels?.map(panel => panel.id)).toEqual(['terminals', 'console', 'processes', 'limits-foot']);
    expect(manifest.actions?.routes?.map(route => route.key)).toContain('GET /v1/ferrets/:ferretId/snapshot');
    const view = await shown('console');
    expect(view.container.textContent).toContain('PANE-LINE-ONE');
    expect(view.container.querySelector('[data-console-input]')).not.toBeNull();
    expect(calls).toContain('GET /v1/ferrets/:ferretId/snapshot');
  });

  it("a ferret with no pane (dsh) gets the Agent process card in the Console's place, and never reads or draws a pane", async () => {
    calls.length = 0;
    const view = await shown('console', 'dsh-session', {
      agentProcess: { state: 'working', startedAt: '2026-12-02T10:00:00.000Z' },
    });
    expect(view.container.querySelector('[data-agent-process]')).not.toBeNull();
    expect(view.container.textContent).toContain('Working on a turn');
    expect(view.container.querySelector('[data-console-input]')).toBeNull();
    expect(view.container.querySelector('[aria-label="Terminal keys"]')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('a panel with no ferret draws nothing', () => {
    for (const id of ['terminals', 'console', 'processes'] as const)
      expect(half().panels?.[id]?.({ subject: undefined } as never)).toBeNull();
  });

  it('the phone key bar sits above the Console on a phone, and only there', async () => {
    const wide = await shown('console');
    expect(wide.container.querySelector('[aria-label="Terminal keys"]')).toBeNull();
    await wide.unmount();
    open.pop();
    const { innerWidth, innerHeight } = window;
    setViewport(390, innerHeight);
    let phone: Mounted | undefined;
    try {
      phone = await shown('console');
      expect(phone.container.querySelector('[aria-label="Terminal keys"]')).not.toBeNull();
      expect(phone.container.querySelector('[data-terminal-key="esc"]')).not.toBeNull();
    } finally {
      // Unmount first: putting the width back resizes the window, and a view still on screen would re-draw outside act.
      if (phone !== undefined) {
        await phone.unmount();
        open.pop();
      }
      setViewport(innerWidth, innerHeight);
    }
  });

  it('the Processes panel lists what runs under the ferret through the client', async () => {
    const view = await shown('processes');
    expect(calls).toContain('GET /v1/ferrets/:ferretId/processes');
    expect(view.container.textContent).toContain('bun test --watch');
  });
});

describe('A555 r7: Settings › Terminals reads once, however often the app re-renders', () => {
  it('a step-up refusal and twenty re-renders send ONE read of the terminal holders, not one per render', async () => {
    const sent: string[] = [];
    const refusing = {
      call: async (key: string): Promise<unknown> => {
        sent.push(key);
        throw Object.assign(new Error('using session terminals needs a passkey confirmation from this device.'), {
          status: 403,
          code: 'grant_step_up_required',
          body: { error: 'x', code: 'grant_step_up_required' },
        });
      },
    } as unknown as PluginClient;
    const built = must(app.build?.({ manifest, client: refusing }), 'the built half');
    const Settings = must(built.settings?.terminals, 'Settings › Terminals') as FunctionComponent<object>;
    let rerender: () => void = () => {};
    function Host() {
      const [, setTick] = useState(0);
      rerender = () => setTick(tick => tick + 1);
      return createElement(Settings, {});
    }
    const view = await mount(createElement(Host));
    open.push(view);
    await settle();
    for (let lap = 0; lap < 20; lap += 1) {
      await interact(() => rerender());
      await settle();
    }
    expect(sent.filter(key => key === 'GET /v1/terminals')).toHaveLength(1);
    expect(view.container.textContent).toContain('passkey');
  });
});
