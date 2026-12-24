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
import { createUpdatesHomeStore } from '../../../app/lib/home-read.ts';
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
  test('of two reads out at once only the newer one counts, whether the older one answers or fails', async () => {
    for (const fails of [false, true]) {
      const answers: ((ok: boolean) => void)[] = [];
      let heard: () => void = () => undefined;
      const client = {
        call: async () => {
          const at = answers.length;
          const ok = await new Promise<boolean>(resolve => answers.push(resolve));
          if (!ok) throw new Error('down');
          return { ...behind(), midTurn: at };
        },
        subscribe: (_event: unknown, run: () => void) => {
          heard = run;
          return () => undefined;
        },
      } as unknown as PluginClient;
      const store = createUpdatesHomeStore(client);
      const stop = store.subscribe(() => undefined);
      heard();
      await settle();
      expect(answers).toHaveLength(2);
      answers[1]?.(true);
      await settle();
      answers[0]?.(!fails);
      await settle();
      expect(store.snapshot()).toMatchObject({ kind: 'ok', view: { midTurn: 1 } });
      expect(store.snapshot()).not.toHaveProperty('newestFailed');
      stop();
    }
  });

  test('an answer that was still out when it came back is not sure, and one more read follows', async () => {
    const answers: (() => void)[] = [];
    const client = {
      call: async () => {
        await new Promise<void>(resolve => answers.push(resolve));
        return behind();
      },
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    const store = createUpdatesHomeStore(client);
    const stop = store.subscribe(() => undefined);
    store.back(Date.now());
    await settle();
    expect(answers).toHaveLength(1);
    answers[0]?.();
    await settle();
    expect(store.snapshot()).toMatchObject({ kind: 'ok', checking: true });
    expect(answers).toHaveLength(2);
    answers[1]?.();
    await settle();
    expect(store.snapshot().kind).toBe('ok');
    expect(store.snapshot()).not.toHaveProperty('checking');
    stop();
  });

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

describe('updates are never "up to date" on an old answer', () => {
  test('a good read, then a read that fails after the return: the line is gone from the count but the page says it could not check', async () => {
    const p = page();
    p.state.broken = false;
    const view = await mount(<p.Page />);
    await settle();
    expect(view.container.querySelector('[data-count]')?.textContent).toBe('1|');
    p.state.broken = true;
    await p.setOnline(false);
    await new Promise(resolve => setTimeout(resolve, 5));
    await p.setOnline(true);
    await settle();
    // The line it last knew stays; the page is told it could not check, so it can not say "nothing needs you".
    expect(view.container.querySelector('[data-count]')?.textContent).toBe('1|updates');
    await view.unmount();
  });

  test('U1: a read that hangs through the outage and then fails does not swallow the return: one more read is made after it', async () => {
    let reads = 0;
    let kill: (() => void) | undefined;
    const client = {
      call: () => {
        reads += 1;
        if (reads > 1) return Promise.resolve(behind());
        return new Promise((_, no) => {
          kill = () => no(new Error('timed out'));
        });
      },
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    const store = createUpdatesHomeStore(client);
    store.subscribe(() => undefined);
    store.back(Date.now() + 1);
    await Promise.resolve();
    expect(reads).toBe(1);
    kill?.();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(reads).toBe(2);
    expect(store.snapshot().kind).toBe('ok');
  });
});

describe('an update answer from before the page was left', () => {
  test('is "checking" until the fresh read is in, and failed when that read fails', async () => {
    const p = page();
    p.state.broken = false;
    const store = createUpdatesHomeStore({
      call: async () => {
        p.state.reads += 1;
        if (p.state.broken) throw new Error('link lost');
        return behind();
      },
      subscribe: () => () => undefined,
    } as unknown as PluginClient);
    const leave = store.subscribe(() => undefined);
    await settle();
    expect(store.snapshot()).not.toHaveProperty('checking');
    leave();
    expect(store.snapshot()).toMatchObject({ kind: 'ok', checking: true });
    p.state.broken = true;
    const leaveAgain = store.subscribe(() => undefined);
    await settle();
    expect(store.snapshot()).toMatchObject({ kind: 'ok', newestFailed: true });
    expect(store.snapshot()).not.toHaveProperty('checking');
    leaveAgain();
  });
});
