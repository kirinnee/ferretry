/**
 * THE COMPUTER COMES BACK, AND UPDATES READ AGAIN: after a failed first read the line says "could not check updates" until the
 * feed is live again, then reads once (not only when an update event happens to arrive).
 */
import { NeedsBoard, useNeedsTotal, type ViewPlace } from '@ferretry/app';
import { interact, mount, WithViewPlace } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, test } from 'bun:test';
import { useState } from 'react';
import { DaemonUpdateViewSchema, planUpdate } from '../../../contract/index.ts';
import { createFootPanel, createNeedsPanel } from '../../../app/views/updates-home.tsx';

const profile = { kind: 'nix-profile', element: 'ferretry' } as const;
const behind = () =>
  DaemonUpdateViewSchema.parse({
    current: '5.0.0',
    method: profile,
    plan: planUpdate(profile, { product: 'ferretry', clientName: 'fy' }),
    check: {
      state: 'ok',
      checkedAt: '2026-10-18T09:00:00.000Z',
      latest: { version: '5.0.1', url: 'https://example.test/r' },
    },
    available: true,
    midTurn: 0,
    autoInstall: false,
    job: null,
  });
const place = (online: boolean): ViewPlace => ({
  daemon: 'd1',
  machine: 'laptop',
  online,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: act => act(),
});
const settle = async (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 20)));
function Count() {
  const { count, reading, failed } = useNeedsTotal();
  return <p data-count>{`${reading ? 'reading' : String(count)}|${failed.join(',')}`}</p>;
}

const page = () => {
  const state = { broken: true, reads: 0 };
  const client = {
    call: async () => {
      state.reads += 1;
      if (state.broken) throw new Error('link lost');
      return behind();
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const Needs = createNeedsPanel(client);
  const Foot = createFootPanel(client);
  let set: (online: boolean) => void = () => undefined;
  function Page() {
    const [online, setOnline] = useState(true);
    set = setOnline;
    return (
      <WithViewPlace place={place(online)}>
        <NeedsBoard>
          <Count />
          <Needs />
          <Foot />
        </NeedsBoard>
      </WithViewPlace>
    );
  }
  return { state, Page, setOnline: (online: boolean) => interact(async () => set(online)) };
};

describe('updates when the computer comes back', () => {
  test('a failed first read is read again once the feed is live, with one request', async () => {
    const p = page();
    const view = await mount(<p.Page />);
    await settle();
    expect(p.state.reads).toBe(1);
    expect(view.container.querySelector('[data-count]')?.textContent).toBe('0|updates');
    p.state.broken = false;
    await p.setOnline(false);
    await p.setOnline(true);
    await settle();
    expect(p.state.reads).toBe(2);
    expect(view.container.querySelector('[data-count]')?.textContent).toBe('1|');
    expect(view.container.textContent).toContain('Update to 5.0.1 is ready');
    await view.unmount();
  });

  test('a normal opening reads once, and a feed that stays up reads nothing more', async () => {
    const p = page();
    p.state.broken = false;
    const view = await mount(<p.Page />);
    await settle();
    await p.setOnline(true);
    await settle();
    expect(p.state.reads).toBe(1);
    await view.unmount();
  });

  test('a read older than the gap is read again, because the release event may have been missed', async () => {
    const p = page();
    p.state.broken = false;
    const view = await mount(<p.Page />);
    await settle();
    await p.setOnline(false);
    await new Promise(resolve => setTimeout(resolve, 5));
    await p.setOnline(true);
    await settle();
    expect(p.state.reads).toBe(2);
    await view.unmount();
  });
});
