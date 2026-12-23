/**
 * THE COMPUTER COMES BACK, AND USAGE'S TWO CARDS READ AGAIN: "Spent today" waited up to five minutes for its next tick and
 * "This computer" never read again after a failed first read. The feed turning live again reads once, only what failed or is older
 * than the gap, and a normal opening reads once.
 */
import { noteClientDaemon } from '@ferretry/app/testing';
import { interact, mount } from '@ferretry/app/testing';
import { WithViewPlace } from '@ferretry/app/testing';
import type { ViewPlace } from '@ferretry/app';
import { describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { SpentTodayPanel } from '../../../app/home/spent-today-panel.tsx';
import { ThisComputerPanel } from '../../../app/home/this-computer-panel.tsx';
import { dayAggregate } from './support/analytics-rows.ts';
import { fakeClient } from './support/client.ts';

const NOW = new Date('2026-12-23T12:00:00.000Z');
const place = (online: boolean): ViewPlace => ({
  daemon: 'd1',
  machine: 'laptop',
  online,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: act => act(),
});
const settle = async (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 40)));

const withFeed = (children: React.ReactNode) => {
  let set: (online: boolean) => void = () => undefined;
  function Page() {
    const [online, setOnline] = useState(true);
    set = setOnline;
    return <WithViewPlace place={place(online)}>{children}</WithViewPlace>;
  }
  return { Page, setOnline: (online: boolean) => interact(async () => set(online)) };
};

const SYSTEM = {
  v: 1,
  at: '2026-12-23T12:00:00.000Z',
  headline: { kind: 'ok', tone: 'ok', text: 'fine' },
  load: { perCpu: 0.38, cpus: 8, problem: false },
  memory: { freeBytes: 25 * 1024 ** 3, totalBytes: 64 * 1024 ** 3, problem: false },
  disk: { freeBytes: 412 * 1024 ** 3, totalBytes: 900 * 1024 ** 3, problem: false },
  daemon: { rssBytes: 100, p99Ms: 4, keepingUp: true, problem: false },
  hold: null,
  ferrets: { known: false, why: 'macos' },
  history: [],
  waiting: { restarts: [], stopped: [] },
};

describe('Spent today when the computer comes back', () => {
  it('reads again at once after a failed first read, not at the next five-minute tick', async () => {
    const state = { broken: true };
    const client = fakeClient({
      'GET /v1/usage/insights': () => {
        if (state.broken) throw new Error('link lost');
        return dayAggregate('2026-12-23', 2, 2);
      },
    });
    const feed = withFeed(<SpentTodayPanel client={client} now={() => NOW} refreshMs={600_000} />);
    const view = await mount(<feed.Page />);
    await settle();
    expect(client.calls).toHaveLength(1);
    expect(view.container.textContent).toContain('not available');
    state.broken = false;
    await feed.setOnline(false);
    await feed.setOnline(true);
    await settle();
    expect(client.calls).toHaveLength(2);
    expect(view.container.textContent).not.toContain('not available');
    await view.unmount();
  });

  it('reads nothing more on a normal opening, or while the feed stays up', async () => {
    const client = fakeClient({ 'GET /v1/usage/insights': dayAggregate('2026-12-23', 2, 2) });
    const feed = withFeed(<SpentTodayPanel client={client} now={() => NOW} refreshMs={600_000} />);
    const view = await mount(<feed.Page />);
    await settle();
    await feed.setOnline(true);
    await settle();
    expect(client.calls).toHaveLength(1);
    await view.unmount();
  });
});

describe('This computer when the computer comes back', () => {
  it('reads again after a failed first read, once, and draws its facts', async () => {
    const state = { broken: true };
    const client = fakeClient({
      'GET /v1/usage/system': () => {
        if (state.broken) throw new Error('link lost');
        return SYSTEM;
      },
    });
    noteClientDaemon(client, 'd1');
    const feed = withFeed(<ThisComputerPanel client={client} />);
    const view = await mount(<feed.Page />);
    await settle();
    expect(client.calls).toHaveLength(1);
    expect(view.container.textContent).toContain('not known');
    state.broken = false;
    await feed.setOnline(false);
    await feed.setOnline(true);
    await settle();
    expect(client.calls).toHaveLength(2);
    expect(view.container.textContent).toContain('38% busy');
    await view.unmount();
  });

  it('reads nothing more on a normal opening, or while the feed stays up', async () => {
    const client = fakeClient({ 'GET /v1/usage/system': SYSTEM });
    const feed = withFeed(<ThisComputerPanel client={client} />);
    const view = await mount(<feed.Page />);
    await settle();
    await feed.setOnline(true);
    await settle();
    expect(client.calls).toHaveLength(1);
    await view.unmount();
  });
});
