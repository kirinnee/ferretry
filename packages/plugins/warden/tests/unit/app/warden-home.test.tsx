import { NeedsBoard, useNeedsTotal } from '@ferretry/app';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, it } from 'bun:test';
import { agoWords, wardenFootFact, wardenHomeNeeds } from '../../../app/features/warden/warden-home-model.ts';
import { createWardenFootPanel, createWardenNeedsPanel } from '../../../app/views/warden-home.tsx';
import { createWardenHomeStore, wardenHomeStore } from '../../../app/lib/warden-home-read.ts';
import { wardenAction, wardenConfig, wardenFlag, wardenStatus } from '../../support/app/warden.ts';

ensureDom();
const NOW = Date.parse('2026-07-31T12:00:00.000Z');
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
  let stopped = 0;
  return {
    every: (run: () => void) => {
      runs.push(run);
      return () => {
        stopped += 1;
      };
    },
    tick: () => {
      for (const run of runs) run();
    },
    stopped: () => stopped,
  };
};
const settle = async (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 10)));

describe('wardenHomeNeeds', () => {
  it('has no line for a computer where nobody waits', () => {
    expect(wardenHomeNeeds(wardenStatus({ lastSweepAt: SWEPT }))).toEqual([]);
  });

  it('names a stuck ferret in plain words with the flag’s own word', () => {
    const lines = wardenHomeNeeds(wardenStatus({ flags: [wardenFlag({ kind: 'agent_frozen', name: 'docs-sweep' })] }));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: 'ferret', title: 'Docs-Sweep looks stuck' });
    expect(lines[0]?.why).toContain('frozen');
    expect(lines[0]?.why).not.toContain('agent_frozen');
  });

  it('says a held action waits for the owner’s OK', () => {
    const lines = wardenHomeNeeds(wardenStatus({ actions: [wardenAction({ outcome: 'held' })] }));
    expect(lines[0]?.title).toBe('A ferret waits for your OK');
  });

  it('draws an open notice that wants the owner, and only that', () => {
    const notice = (id: string, needsOwner: boolean) => ({
      id,
      title: id,
      why: 'Less than 1 GB is free.',
      howToResolve: 'Free some.',
      since: '2026-07-31T10:00:00.000Z',
      needsOwner,
    });
    const lines = wardenHomeNeeds(
      wardenStatus({ notices: [notice('The disk is nearly full', true), notice('Day line', false)] }),
    );
    expect(lines.map(line => line.title)).toEqual(['The disk is nearly full']);
  });

  it('stops at four and says how many more wait on the Warden page', () => {
    const flags = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(ferret => wardenFlag({ ferret, name: ferret }));
    const lines = wardenHomeNeeds(wardenStatus({ flags }));
    expect(lines).toHaveLength(5);
    expect(lines.at(-1)).toMatchObject({ kind: 'more', title: '3 more on the Warden page' });
  });

  it('says the Warden’s own trouble as ONE line, and says nothing when only its login is signed out', () => {
    const alarming = wardenStatus({ selfWatch: { state: 'stalled', sentence: 'The sweep stopped.' } as never });
    expect(wardenHomeNeeds(alarming).map(line => line.kind)).toEqual(['self']);
    const signedOut = wardenStatus({
      failover: {
        policy: 'fallback',
        failureThreshold: 3,
        cooldownMinutes: 30,
        accounts: [{ agent: 'claude-default', eligible: false, quota: { authOk: false } as never }],
        exhaustedSince: '2026-07-31T11:00:00.000Z',
      },
    });
    expect(wardenHomeNeeds(signedOut)).toEqual([]);
  });
});

describe('wardenFootFact', () => {
  it('says when the ferrets were last checked', () => {
    expect(wardenFootFact(wardenStatus({ lastSweepAt: SWEPT }), NOW)).toEqual({
      tone: 'ok',
      words: 'Ferrets checked 1 min ago',
    });
  });

  it('warns, in other words, when they are off, late or never checked', () => {
    expect(wardenFootFact(wardenStatus({ config: wardenConfig({ enabled: false }) }), NOW)).toEqual({
      tone: 'warn',
      words: 'Ferret checks are off',
    });
    expect(
      wardenFootFact(wardenStatus({ lastSweepAt: SWEPT, selfWatch: { state: 'overloaded' } as never }), NOW),
    ).toEqual({
      tone: 'warn',
      words: 'Ferret checks are late',
    });
    expect(wardenFootFact(wardenStatus(), NOW)).toEqual({ tone: 'warn', words: 'Ferret checks have not run yet' });
  });

  it('counts time in words', () => {
    expect(agoWords(SWEPT, NOW)).toBe('1 min ago');
    expect(agoWords('2026-07-31T11:59:50.000Z', NOW)).toBe('just now');
    expect(agoWords('2026-07-31T09:00:00.000Z', NOW)).toBe('3 h ago');
    expect(agoWords('2026-07-29T12:00:00.000Z', NOW)).toBe('2 days ago');
    expect(agoWords('not a time', NOW)).toBeUndefined();
  });
});

describe('the shared status read', () => {
  it('asks once for two readers, reads again each tick, and stops with the last', async () => {
    const clock = manual();
    const client = clientOf(() => wardenStatus({ lastSweepAt: SWEPT }));
    const store = createWardenHomeStore(client, { every: clock.every, isHidden: () => false });
    const first = store.subscribe(() => undefined);
    const second = store.subscribe(() => undefined);
    expect(store.snapshot()).toEqual({ kind: 'reading' });
    await settle();
    expect(client.calls).toEqual(['GET /v1/warden/status']);
    expect(store.snapshot().kind).toBe('ok');
    clock.tick();
    await settle();
    expect(client.calls).toHaveLength(2);
    first();
    expect(clock.stopped()).toBe(0);
    second();
    expect(clock.stopped()).toBe(1);
  });

  it('is failed when the first read fails, and keeps the last good read when a later one fails', async () => {
    const clock = manual();
    let fail = true;
    const client = clientOf(() => {
      if (fail) throw new Error('down');
      return wardenStatus({ lastSweepAt: SWEPT });
    });
    const store = createWardenHomeStore(client, { every: clock.every, isHidden: () => false });
    store.subscribe(() => undefined);
    await settle();
    expect(store.snapshot()).toEqual({ kind: 'failed' });
    fail = false;
    clock.tick();
    await settle();
    expect(store.snapshot().kind).toBe('ok');
    fail = true;
    clock.tick();
    await settle();
    expect(store.snapshot().kind).toBe('ok');
  });

  it('reads nothing while the tab is hidden', async () => {
    const client = clientOf(() => wardenStatus());
    createWardenHomeStore(client, { every: manual().every, isHidden: () => true }).subscribe(() => undefined);
    await settle();
    expect(client.calls).toEqual([]);
  });

  it('is one store per client', () => {
    const client = clientOf(() => wardenStatus());
    expect(wardenHomeStore(client)).toBe(wardenHomeStore(client));
  });
});

function Count() {
  const { count, reading, failed } = useNeedsTotal();
  return <p data-count>{`${reading ? 'reading' : String(count)}|${failed.join(',')}`}</p>;
}

describe('the first page places', () => {
  const draw = async (client: PluginClient) => {
    const Needs = createWardenNeedsPanel(client);
    const Foot = createWardenFootPanel(client);
    const view = await mount(
      <NeedsBoard>
        <Count />
        <Needs />
        <Foot />
      </NeedsBoard>,
    );
    return view;
  };
  const count = (view: Awaited<ReturnType<typeof mount>>): string | null | undefined =>
    view.container.querySelector('[data-count]')?.textContent;

  it('says it is reading, never a number, before the first read comes back', async () => {
    const view = await draw(clientOf(() => new Promise(() => undefined)));
    try {
      expect(count(view)).toBe('reading|');
    } finally {
      await view.unmount();
    }
  });

  it('draws nothing and counts none when nobody waits, with one fact at the foot', async () => {
    const client = clientOf(() => wardenStatus({ lastSweepAt: new Date().toISOString() }));
    const view = await draw(client);
    try {
      await settle();
      expect(count(view)).toBe('0|');
      expect(view.container.querySelector('.fy-need')).toBeNull();
      expect(view.container.textContent).toContain('Ferrets checked just now');
      expect(client.calls.filter(call => call === 'GET /v1/warden/status')).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('draws a line with a Look button and counts it', async () => {
    const view = await draw(clientOf(() => wardenStatus({ flags: [wardenFlag({ name: 'docs' })] })));
    try {
      await settle();
      expect(count(view)).toBe('1|');
      expect(view.container.textContent).toContain('Docs looks stuck');
      expect(view.container.textContent).toContain('Look');
    } finally {
      await view.unmount();
    }
  });

  it('says what could not be checked when the read failed, and draws no foot fact', async () => {
    const view = await draw(
      clientOf(() => {
        throw new Error('down');
      }),
    );
    try {
      await settle();
      expect(count(view)).toBe('0|ferret checks');
      expect(view.container.querySelector('.fy-quiet')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
