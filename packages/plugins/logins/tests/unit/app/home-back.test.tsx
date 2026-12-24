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

  it('share one read on the real page, where nobody hands them a store', async () => {
    let reads = 0;
    const client = {
      call: async () => {
        reads += 1;
        return loginList(login({ id: 'a' }));
      },
    } as never;
    const view = await mount(
      <WithViewPlace place={place(true)}>
        <NeedsBoard>
          <HomeLeftPanel client={client} />
          <HomeSignedOutPanel client={client} />
          <HomePausedPanel client={client} />
          <Count />
        </NeedsBoard>
      </WithViewPlace>,
    );
    await settle();
    expect(reads).toBe(1);
    expect(view.container.querySelector('[data-count]')?.textContent).toBe('0|');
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

describe('logins are never "all signed in" on an old answer', () => {
  /** One good read (none signed out, none paused), then the link fails and comes back: the read after it fails. */
  const gap = async (panel: 'signed-out' | 'paused') => {
    let broken = false;
    const client = {
      call: async () => {
        if (broken) throw new Error('link lost');
        return loginList(login({ id: 'a' }));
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
            {panel === 'signed-out' ? (
              <HomeSignedOutPanel client={client} store={store} />
            ) : (
              <HomePausedPanel client={client} store={store} />
            )}
            <Count />
          </NeedsBoard>
        </WithViewPlace>
      );
    }
    const view = await mount(<Page />);
    await settle();
    const said = () => view.container.querySelector('[data-count]')?.textContent;
    expect(said()).toBe('0|');
    broken = true;
    await interact(async () => set(false));
    later = 5000;
    await interact(async () => set(true));
    await settle();
    const after = said();
    await view.unmount();
    later = 0;
    return after;
  };

  it('L1 signed out: a good read, a gap, and the read after it fails says it could not check', async () => {
    expect(await gap('signed-out')).toBe('0|sign-ins');
  });

  it('paused: the same, in its own words', async () => {
    expect(await gap('paused')).toBe('0|limits');
  });

  it('an answer that lands after the page was left is old for the next to draw it', async () => {
    let release: () => void = () => undefined;
    const client = {
      call: async () => {
        await new Promise<void>(resolve => (release = resolve));
        return loginList(login({ id: 'a' }));
      },
    } as never;
    const store = new HomeLogins(client, env, undefined);
    const stop = store.watch();
    await settle();
    stop();
    release();
    await settle();
    expect(store.snapshot()).toMatchObject({ kind: 'ready', checking: true });
  });

  it('an answer that was still out when the computer came back is not sure, and one more read follows', async () => {
    const answers: (() => void)[] = [];
    const client = {
      call: async () => {
        await new Promise<void>(resolve => answers.push(resolve));
        return loginList(login({ id: 'a' }));
      },
    } as never;
    const store = new HomeLogins(client, env, undefined);
    const stop = store.watch();
    store.back(Date.now() + 10_000);
    await settle();
    expect(answers).toHaveLength(1);
    answers[0]?.();
    await settle();
    expect(store.snapshot()).toMatchObject({ kind: 'ready', checking: true });
    expect(answers).toHaveLength(2);
    answers[1]?.();
    await settle();
    expect(store.snapshot().kind).toBe('ready');
    expect(store.snapshot()).not.toHaveProperty('checking');
    stop();
  });

  it('a read that works again clears it', async () => {
    const state = { broken: false };
    const client = {
      call: async () => {
        if (state.broken) throw new Error('link lost');
        return loginList(login({ id: 'a' }));
      },
    } as never;
    const store = new HomeLogins(client, env, undefined);
    const stop = store.watch();
    await settle();
    state.broken = true;
    store.back(Date.now() + 10_000);
    later = 5000;
    await settle();
    expect((store.snapshot() as { newestFailed?: true }).newestFailed).toBe(true);
    state.broken = false;
    store.back(Date.now() + 20_000);
    later = 10_000;
    await settle();
    expect((store.snapshot() as { newestFailed?: true }).newestFailed).toBeUndefined();
    stop();
    later = 0;
  });
});

describe('logins read before the page was left are not today’s answer', () => {
  it('coming back to the page is "checking" until the fresh read is in', async () => {
    let release: () => void = () => undefined;
    let held = false;
    const client = {
      call: async () => {
        if (held) await new Promise<void>(resolve => (release = resolve));
        return loginList(login({ id: 'a' }));
      },
    } as never;
    const store = new HomeLogins(client, env, undefined);
    const Total = () => {
      const { count, reading } = useNeedsTotal();
      return <p data-total>{`${String(count)}|${reading ? 'reading' : 'sure'}`}</p>;
    };
    const page = (
      <NeedsBoard>
        <HomeSignedOutPanel client={client} store={store} />
        <HomePausedPanel client={client} store={store} />
        <Total />
      </NeedsBoard>
    );
    const first = await mount(page);
    await settle();
    expect(first.container.querySelector('[data-total]')?.textContent).toBe('0|sure');
    await first.unmount();
    held = true;
    later = 3_600_000;
    const second = await mount(page);
    await settle();
    expect(second.container.querySelector('[data-total]')?.textContent).toBe('0|reading');
    release();
    await settle();
    expect(second.container.querySelector('[data-total]')?.textContent).toBe('0|sure');
    await second.unmount();
    later = 0;
  });
});
