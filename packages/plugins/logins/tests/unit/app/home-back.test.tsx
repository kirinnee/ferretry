/**
 * THE COMPUTER COMES BACK, AND THE LOGINS PANELS READ AGAIN: after a failed first read, when the feed is live again, the three
 * panels that share the read stop saying "Could not …" without waiting for the tab to be hidden and shown.
 */
import { describe, expect, it } from 'bun:test';
import { NeedsBoard, useNeedsTotal, type ViewPlace } from '@ferretry/app';
import { WithViewPlace } from '@ferretry/app/testing';
import { useState } from 'react';
import { HomeLeftPanel } from '../../../app/home/home-left-panel.tsx';
import { HomePausedPanel } from '../../../app/home/home-paused-panel.tsx';
import { HomeSignedOutPanel } from '../../../app/home/home-signed-out-panel.tsx';
import { HomeLogins } from '../../../app/lib/home-logins-store.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount } from '../support/dom.ts';

const place = (online: boolean): ViewPlace => ({
  daemon: 'd1',
  machine: 'laptop',
  online,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: act => act(),
});
/** Moves the store's own clock: a gap longer than its pause between two reads. */
let later = 0;
const env = {
  now: () => Date.now() + later,
  schedule: (run: () => void) => {
    const handle = setTimeout(run, 0);
    return () => clearTimeout(handle);
  },
};
const settle = async (): Promise<void> => {
  await interact(() => new Promise(resolve => setTimeout(resolve, 40)));
};

function Count() {
  const total = useNeedsTotal();
  return <p data-count>{`${String(total.count)}|${total.failed.join(',')}`}</p>;
}

/** The three panels on one shared store, a client that can be broken and mended, and a handle on the feed. */
const page = () => {
  const state = { broken: true, reads: 0 };
  const client = {
    call: async () => {
      state.reads += 1;
      if (state.broken) throw new Error('link lost');
      return loginList(
        login({
          id: 'a',
          status: {
            word: 'needs_sign_in',
            label: 'x',
            reason: 'not_signed_in',
            explanation: 'x',
            lastCheckInconclusive: false,
          },
        }),
      );
    },
  } as never;
  const store = new HomeLogins(client, env, undefined);
  let set: (online: boolean) => void = () => undefined;
  function Page() {
    const [online, setOnline] = useState(true);
    set = setOnline;
    return (
      <WithViewPlace place={place(online)}>
        <NeedsBoard>
          <HomeLeftPanel client={client} store={store} />
          <HomeSignedOutPanel client={client} store={store} />
          <HomePausedPanel client={client} store={store} />
          <Count />
        </NeedsBoard>
      </WithViewPlace>
    );
  }
  return { state, Page, setOnline: (online: boolean) => interact(async () => set(online)) };
};

describe('the logins panels when the computer comes back', () => {
  it('read again once after a failed first read, and say what they know', async () => {
    const p = page();
    const view = await mount(<p.Page />);
    await settle();
    expect(p.state.reads).toBe(1);
    expect(view.container.textContent).toContain('Could not read your logins');
    expect(view.container.querySelector('[data-count]')?.textContent).toContain('sign-ins');
    p.state.broken = false;
    await p.setOnline(false);
    await p.setOnline(true);
    await settle();
    expect(p.state.reads).toBe(2);
    expect(view.container.textContent).not.toContain('Could not read your logins');
    expect(view.container.textContent).toContain('is signed out');
    await view.unmount();
  });

  it('read again once after a read older than the gap, and not at all on a normal opening', async () => {
    const p = page();
    p.state.broken = false;
    const view = await mount(<p.Page />);
    await settle();
    expect(p.state.reads).toBe(1);
    await p.setOnline(false);
    await new Promise(resolve => setTimeout(resolve, 5));
    await p.setOnline(true);
    await settle();
    // The list held was read before the feed went down: a change may have been missed, so one read (not one per panel).
    expect(p.state.reads).toBe(2);
    await view.unmount();
  });

  it('three panels that hear it in one moment make ONE read, also long after the last one', async () => {
    const p = page();
    p.state.broken = false;
    const view = await mount(<p.Page />);
    await settle();
    await p.setOnline(false);
    later += 3_600_000;
    await p.setOnline(true);
    await settle();
    expect(p.state.reads).toBe(2);
    await view.unmount();
  });

  it('read nothing when the feed stays up', async () => {
    const p = page();
    p.state.broken = false;
    const view = await mount(<p.Page />);
    await settle();
    await p.setOnline(true);
    await settle();
    expect(p.state.reads).toBe(1);
    await view.unmount();
  });
});
