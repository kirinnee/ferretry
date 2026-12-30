/**
 * THE WARDEN'S "NEEDS YOU" SAYS "NOTHING" ONLY WHEN IT IS SURE: an old answer after failed polls, or a status that left the notices out
 * (the daemon could not read them: unknown, never none), says it could not check; one failed poll alone does not flicker; and the open
 * asks on the owner its lines stand for are said in `asks` so Asks does not say them twice.
 */
import { NeedsBoard, useNeedsAnswers, useNeedsTotal, type ViewPlace } from '@ferretry/app';
import { ensureDom, interact, mount, WithViewPlace } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { InstantSchema } from '@ferretry/std';
import { describe, expect, it, setSystemTime } from 'bun:test';
import { useState } from 'react';
import { createWardenHomeStore, WARDEN_HOME_FAILED_AFTER } from '../../../app/lib/warden-home-read.ts';
import { wardenHomeNeeds } from '../../../app/features/warden/warden-home-model.ts';
import { createWardenNeedsPanel, wardenNeedsAnswer } from '../../../app/views/warden-home.tsx';
import { wardenFlag, wardenStatus } from '../../support/app/warden.ts';

ensureDom();
const SWEPT = '2026-07-31T11:59:00.000Z';

const clientOf = (answer: () => unknown): PluginClient & { readonly calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    call: async (route: string) => {
      calls.push(route);
      return answer();
    },
  } as unknown as PluginClient & { readonly calls: string[] };
};
const manual = () => {
  const runs: (() => void)[] = [];
  return {
    every: (run: () => void) => {
      runs.push(run);
      return () => undefined;
    },
    tick: async () => {
      for (const run of runs) run();
      await new Promise(resolve => setTimeout(resolve, 5));
    },
  };
};
const settle = async (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 15)));
/** How many times the Warden's status was read (the offer's own record read is another route and is not counted). */
const statusReads = (client: { readonly calls: readonly string[] }): number =>
  client.calls.filter(call => call === 'GET /v1/warden/status').length;
const task = (id: string) => ({
  id,
  title: id,
  why: 'Less than 1 GB is free.',
  howToResolve: 'Free some.',
  since: InstantSchema.parse('2026-07-31T10:00:00.000Z'),
  needsOwner: true,
});
const place = (online: boolean): ViewPlace => ({
  daemon: 'd1',
  machine: 'laptop',
  online,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: act => act(),
});

function Count() {
  const { count, reading, failed } = useNeedsTotal();
  const answers = useNeedsAnswers();
  const asks = (answers.get('warden.warden-needs') as { asks?: number } | undefined)?.asks;
  return <p data-count>{`${reading ? 'reading' : String(count)}|${failed.join(',')}|${asks ?? '-'}`}</p>;
}
const said = (container: HTMLElement): string | null | undefined =>
  container.querySelector('[data-count]')?.textContent;

describe('the Warden store after a good read', () => {
  it(`one failed poll is not a failure; ${WARDEN_HOME_FAILED_AFTER} in a row are (two minutes)`, async () => {
    const m = manual();
    let down = false;
    const store = createWardenHomeStore(
      clientOf(() => {
        if (down) throw new Error('x');
        return wardenStatus({ lastSweepAt: SWEPT });
      }),
      { every: m.every, isHidden: () => false },
    );
    const off = store.subscribe(() => undefined);
    await settle();
    expect(store.snapshot().kind).toBe('ok');
    down = true;
    await m.tick();
    expect(store.snapshot()).toMatchObject({ kind: 'ok' });
    expect((store.snapshot() as { newestFailed?: true }).newestFailed).toBeUndefined();
    await m.tick();
    expect((store.snapshot() as { newestFailed?: true }).newestFailed).toBe(true);
    down = false;
    await m.tick();
    expect((store.snapshot() as { newestFailed?: true }).newestFailed).toBeUndefined();
    off();
  });
});

describe('what the Warden says to Needs you', () => {
  const answer = async (status: unknown) => {
    const client = clientOf(() => status);
    const Needs = createWardenNeedsPanel(client);
    const view = await mount(
      <NeedsBoard>
        <Count />
        <Needs />
      </NeedsBoard>,
    );
    await settle();
    const out = said(view.container);
    await view.unmount();
    return out;
  };

  it('W1: a status without notices is unknown, never none', async () => {
    const { notices: _notices, ...without } = wardenStatus({ lastSweepAt: SWEPT });
    expect(await answer(without)).toBe('0|ferret checks|-');
  });

  it('a status with notices read as none is sure: a plain 0', async () => {
    expect(await answer(wardenStatus({ lastSweepAt: SWEPT }))).toBe('0||-');
  });

  it('D1: its machine-own asks on the owner are counted in asks, the ones behind "N more" too', async () => {
    const flags = ['a', 'b', 'c', 'd', 'e'].map(ferret => wardenFlag({ ferret, name: ferret }));
    const out = await answer(
      wardenStatus({ lastSweepAt: SWEPT, flags, notices: [task('Disk is nearly full'), task('Memory is low')] }),
    );
    // four lines stand and a "more" line: 4 + 1 + the Warden's own is none; every one of the 7 is drawn or behind "more".
    expect(out?.endsWith('|2')).toBe(true);
  });

  it('a notice that only informs is not an ask on the owner', async () => {
    const informing = { ...task('Day line'), needsOwner: false };
    expect(await answer(wardenStatus({ lastSweepAt: SWEPT, notices: [informing] }))).toBe('0||-');
  });
});

describe('the Warden when the computer comes back', () => {
  it('reads the status again at once, not at the next minute, once', async () => {
    const state = { down: true };
    const client = clientOf(() => {
      if (state.down) throw new Error('x');
      return wardenStatus({ lastSweepAt: SWEPT });
    });
    const Needs = createWardenNeedsPanel(client);
    let set: (online: boolean) => void = () => undefined;
    function Page() {
      const [online, setOnline] = useState(true);
      set = setOnline;
      return (
        <WithViewPlace place={place(online)}>
          <NeedsBoard>
            <Count />
            <Needs />
          </NeedsBoard>
        </WithViewPlace>
      );
    }
    const view = await mount(<Page />);
    await settle();
    expect(statusReads(client)).toBe(1);
    expect(said(view.container)).toBe('0|ferret checks|-');
    state.down = false;
    await interact(async () => set(false));
    await interact(async () => set(true));
    await settle();
    expect(statusReads(client)).toBe(2);
    expect(said(view.container)).toBe('0||-');
    await view.unmount();
  });

  it('a normal opening makes one read, and a feed that stays up no more', async () => {
    const client = clientOf(() => wardenStatus({ lastSweepAt: SWEPT }));
    const Needs = createWardenNeedsPanel(client);
    let set: (online: boolean) => void = () => undefined;
    function Page() {
      const [online, setOnline] = useState(true);
      set = setOnline;
      return (
        <WithViewPlace place={place(online)}>
          <NeedsBoard>
            <Needs />
          </NeedsBoard>
        </WithViewPlace>
      );
    }
    const view = await mount(<Page />);
    await settle();
    await interact(async () => set(true));
    await settle();
    expect(statusReads(client)).toBe(1);
    await view.unmount();
  });
});

describe('a Warden answer from before the page was left or hidden', () => {
  const quiet = () => ({ ...wardenStatus({}), notices: [], flags: [], held: [] });

  it('is "checking" for the next to draw it, and one failed poll is enough to say so', async () => {
    let down = false;
    const store = createWardenHomeStore(
      clientOf(() => {
        if (down) throw new Error('x');
        return quiet();
      }),
      { every: manual().every, whenShown: () => () => undefined },
    );
    const leave = store.subscribe(() => undefined);
    await settle();
    expect(store.snapshot()).not.toHaveProperty('checking');
    leave();
    expect(wardenNeedsAnswer(store.snapshot(), 0)).toEqual({ reading: true, drawn: 0 });
    down = true;
    const leaveAgain = store.subscribe(() => undefined);
    await settle();
    expect(wardenNeedsAnswer(store.snapshot(), 0)).toEqual({ failed: 'ferret checks', drawn: 0 });
    leaveAgain();
  });

  it('a tab shown again polls at once, not at the next minute; a glance away does not', async () => {
    let show: () => void = () => undefined;
    const client = clientOf(quiet);
    const store = createWardenHomeStore(client, {
      every: manual().every,
      whenShown: listener => {
        show = listener;
        return () => undefined;
      },
    });
    const leave = store.subscribe(() => undefined);
    await settle();
    show();
    await settle();
    expect(client.calls).toHaveLength(1);
    setSystemTime(new Date(Date.now() + 3_600_000));
    try {
      show();
      expect(store.snapshot()).toMatchObject({ checking: true });
      await settle();
      expect(client.calls).toHaveLength(2);
      expect(wardenNeedsAnswer(store.snapshot(), 0)).toBe(0);
    } finally {
      setSystemTime();
      leave();
    }
  });
});

describe('the Warden’s notices about ferrets', () => {
  const notice = (ferret: string, title: string) => ({
    id: `A-${ferret}`,
    ferret,
    title,
    why: 'Open its terminal and choose.',
    since: SWEPT,
  });

  it('are lines of their own, except about a ferret that has its line already', () => {
    const status = wardenStatus({
      flags: [wardenFlag({ ferret: 'a' })],
      ferretNotices: [notice('a', 'Ada is waiting on a trust prompt'), notice('b', 'Zoe is waiting on a trust prompt')],
    } as never);
    const lines = wardenHomeNeeds(status, Date.parse(SWEPT));
    expect(lines.map(line => line.kind)).toEqual(['ferret-notice', 'ferret']);
    expect(lines[0]).toMatchObject({ ferret: 'b', notice: 'A-b', title: 'Zoe is waiting on a trust prompt' });
  });

  it('are "could not check", never none, when the machine could not read them', () => {
    const { ferretNotices: _left, ...status } = wardenStatus({}) as never as Record<string, unknown>;
    expect(wardenNeedsAnswer({ kind: 'ok', status: status as never }, 0)).toMatchObject({ failed: 'ferret checks' });
  });
});
