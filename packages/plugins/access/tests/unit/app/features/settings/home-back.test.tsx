/**
 * THE COMPUTER COMES BACK, AND ACCESS' TWO LINES READ AGAIN: the passkey line and the notifications line said "could not check"
 * after a failed first read and never read again. Now the feed turning live again reads once, only what failed or is older than the
 * gap, and a normal opening reads once.
 */
import { BannerQueue, BannerQueueProvider, NeedsBoard, useNeedsTotal, type ViewPlace } from '@ferretry/app';
import { noteClientDaemon, WithViewPlace } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { PasskeyNudge } from '../../../../../app/features/settings/passkey-nudge.tsx';
import { NotificationsOffNeed } from '../../../../../app/features/settings/machine-notifications-settings.tsx';
import { daemonConnection } from '../../../../../app/shell-grants.ts';
import type { NudgeStorage } from '../../../../../app/lib/passkey-panel.ts';
import type { StepUpClient } from '../../../../../app/lib/step-up-client.ts';
import { browser, machine } from '../../../../support/app/push.ts';
import { interact, mount } from '../../../../support/app/dom.ts';

const place = (online: boolean): ViewPlace => ({
  daemon: 'daemon-alpha',
  machine: 'laptop',
  online,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: act => act(),
});
const settle = async (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 30)));

function Count() {
  const { count, reading, failed } = useNeedsTotal();
  return <p data-count>{`${reading ? 'reading' : String(count)}|${failed.join(',')}`}</p>;
}
const said = (container: HTMLElement): string | null | undefined =>
  container.querySelector('[data-count]')?.textContent;

/** A page with a handle on the computer's feed. */
const withFeed = (children: React.ReactNode) => {
  let set: (online: boolean) => void = () => undefined;
  function Page() {
    const [online, setOnline] = useState(true);
    set = setOnline;
    return (
      <WithViewPlace place={place(online)}>
        <BannerQueueProvider value={new BannerQueue(() => undefined)}>
          <NeedsBoard>
            <Count />
            {children}
          </NeedsBoard>
        </BannerQueueProvider>
      </WithViewPlace>
    );
  }
  return { Page, setOnline: (online: boolean) => interact(async () => set(online)) };
};

const memory = (): NudgeStorage => {
  const values = new Map<string, string>();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) };
};

describe('the passkey line when the computer comes back', () => {
  const connection = daemonConnection({ daemonId: 'daemon-alpha', baseUrl: 'https://a.example.test', deviceId: 't' });
  const make = () => {
    const state = { broken: true, reads: 0 };
    const create = async (): Promise<StepUpClient> =>
      ({
        request: async () => {
          state.reads += 1;
          if (state.broken) throw new Error('link lost');
          return { passkeys: [], registration: 'first-window' };
        },
      }) as unknown as StepUpClient;
    const storage = memory();
    const feed = withFeed(
      <PasskeyNudge
        connection={connection}
        createClient={create}
        onOpenSecurity={() => undefined}
        passkeysSkipped={false}
        storage={() => storage}
      />,
    );
    return { state, ...feed };
  };

  it('reads again after a failed first read, once, and draws the line', async () => {
    const h = make();
    const view = await mount(<h.Page />);
    await settle();
    expect(h.state.reads).toBe(1);
    expect(said(view.container)).toBe('0|passkeys');
    h.state.broken = false;
    await h.setOnline(false);
    await h.setOnline(true);
    await settle();
    expect(h.state.reads).toBe(2);
    expect(said(view.container)).toBe('1|');
    expect(view.container.textContent).toContain('Add a passkey');
    await view.unmount();
  });

  it('reads nothing more on a normal opening, or while the feed stays up', async () => {
    const h = make();
    h.state.broken = false;
    const view = await mount(<h.Page />);
    await settle();
    await h.setOnline(true);
    await settle();
    expect(h.state.reads).toBe(1);
    await view.unmount();
  });
});

describe('the notifications line when the computer comes back', () => {
  it('reads again after a failed first read, once, and says what it finds', async () => {
    const { client: noted } = machine();
    const state = { broken: true, reads: 0 };
    const client = new Proxy(noted, {
      get: (target, key, receiver) =>
        key === 'call'
          ? async (route: string, init?: unknown) => {
              if (route === 'GET /v1/push/subscriptions') {
                state.reads += 1;
                if (state.broken) throw new Error('link lost');
              }
              return (target as unknown as { call: (route: string, init?: unknown) => Promise<unknown> }).call(
                route,
                init,
              );
            }
          : Reflect.get(target, key, receiver),
    });
    noteClientDaemon(client, 'daemon-a');
    const { host } = browser('default');
    const feed = withFeed(<NotificationsOffNeed client={client} host={host} />);
    const view = await mount(<feed.Page />);
    await settle();
    expect(state.reads).toBe(1);
    expect(said(view.container)).toContain('notifications');
    state.broken = false;
    await feed.setOnline(false);
    await feed.setOnline(true);
    await settle();
    expect(state.reads).toBe(2);
    expect(said(view.container)).toBe('1|');
    expect(view.container.textContent).toContain('Notifications are off');
    await view.unmount();
  });

  it('reads once on a normal opening and nothing while the feed stays up', async () => {
    const { client, calls } = machine();
    const { host } = browser('default');
    const feed = withFeed(<NotificationsOffNeed client={client} host={host} />);
    const view = await mount(<feed.Page />);
    await settle();
    await feed.setOnline(true);
    await settle();
    expect(calls.filter(route => route === 'GET /v1/push/subscriptions')).toHaveLength(1);
    await view.unmount();
  });
});
