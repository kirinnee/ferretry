import { NeedsBoard, useNeedsTotal } from '@ferretry/app';
import { InstantSchema } from '@ferretry/std';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, it } from 'bun:test';
import {
  agoWords,
  titledNeed,
  wardenFootFact,
  wardenHomeNeeds,
} from '../../../app/features/warden/warden-home-model.ts';
import { createWardenFootPanel, createWardenNeedsPanel } from '../../../app/views/warden-home.tsx';
import { createWardenHomeStore, wardenHomeStore } from '../../../app/lib/warden-home-read.ts';
import { FLAG_CHIPS } from '../../../app/features/warden/warden-vocabulary.ts';
import { wardenAction, wardenConfig, wardenFlag, wardenStatus } from '../../support/app/warden.ts';
import { wardenNeedsYouFerrets } from '../../../app/features/warden/warden-status-model.ts';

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
    expect(lines[0]?.why).toBe('It has stopped responding.');
  });

  it('says what is wrong in one plain sentence per kind, with the time where the flag has it', () => {
    const say = (flag: Parameters<typeof wardenFlag>[0], now = NOW) =>
      wardenHomeNeeds(wardenStatus({ flags: [wardenFlag(flag)] }), now)[0]?.why;
    expect(say({ kind: 'report_overdue', idleMinutes: 180 })).toBe('It has not answered its lead for 3 hours.');
    expect(say({ kind: 'agent_frozen', since: '2026-07-31T11:40:00.000Z' })).toBe('It has not moved for 20 minutes.');
    expect(say({ kind: 'dead_monitor' })).toBe('Its terminal is gone.');
    expect(say({ kind: 'input_stuck' })).toBe('A message to it was never sent.');
    expect(say({ kind: 'sus_thinking', idleMinutes: 90 })).toBe('It has been thinking for 2 hours.');
  });

  it('never uses a chip word, "flagged" or a raw code, whatever the kind', () => {
    for (const kind of Object.keys(FLAG_CHIPS) as (keyof typeof FLAG_CHIPS)[]) {
      const why = wardenHomeNeeds(wardenStatus({ flags: [wardenFlag({ kind, idleMinutes: 200 })] }))[0]?.why;
      if (kind === 'unattended_question') continue;
      expect(why).toMatch(/^[A-Z].*\.$/u);
      expect(why).not.toMatch(/flagged|_/iu);
    }
  });

  it('falls back to the flag’s own detail only when it reads as a plain sentence, for a kind it has no words for', () => {
    const odd = (detail: string) =>
      wardenHomeNeeds(wardenStatus({ flags: [wardenFlag({ kind: 'brand_new_kind' as never, detail })] }))[0]?.why;
    expect(odd('Its disk quota ran out.')).toBe('Its disk quota ran out.');
    expect(odd('no_monitor attached')).toBe('Nothing is looking into it.');
  });

  it('never gives a question nobody answered a line, and does not count it (Agenda and Asks say it)', () => {
    const status = wardenStatus({
      flags: [
        wardenFlag({ kind: 'unattended_question', ferret: 'asking' }),
        wardenFlag({ ferret: 'lost', name: 'lost' }),
      ],
    });
    expect(wardenHomeNeeds(status).map(line => line.title)).toEqual(['Lost looks stuck']);
    expect(wardenHomeNeeds(wardenStatus({ flags: [wardenFlag({ kind: 'unattended_question' })] }))).toEqual([]);
  });

  it('says a held action waits for the owner’s OK', () => {
    const lines = wardenHomeNeeds(
      wardenStatus({
        flags: [wardenFlag({ kind: 'dead_monitor' })],
        actions: [wardenAction({ outcome: 'held', anomalyKind: 'dead_monitor' })],
      }),
    );
    expect(lines[0]?.title).toBe('A ferret waits for your OK');
  });

  describe('a held row says "waits for your OK" only while a flag of the same ferret AND kind stands', () => {
    const revive = wardenAction({
      outcome: 'held',
      action: 'revive',
      detail: 'Crashed at 9:00 PM, waits because the computer is busy; goes on by itself.',
    });
    const notMoved = wardenAction({
      outcome: 'held',
      action: 'failover',
      detail: 'Automatic moves off claude-1 stay off because the move approval is still unanswered.',
    });

    it('does not ask for an OK for a revive that waits because the computer is busy (no kind, goes on by itself)', () => {
      const status = wardenStatus({ flags: [wardenFlag()], actions: [revive] });
      expect(wardenHomeNeeds(status).map(line => line.title)).toEqual(['A ferret looks stuck']);
      expect(wardenHomeNeeds(wardenStatus({ actions: [revive] }))).toEqual([]);
    });

    it('does not ask for an OK for a move that was not made (no kind)', () => {
      expect(wardenHomeNeeds(wardenStatus({ actions: [notMoved] }))).toEqual([]);
    });

    it('does not ask for an OK for a ferret that has ended (no flag stands for it)', () => {
      const status = wardenStatus({
        flags: [wardenFlag({ ferret: 'alive', kind: 'dead_monitor' })],
        actions: [wardenAction({ ferret: 'gone', outcome: 'held', anomalyKind: 'dead_monitor' })],
      });
      expect(wardenNeedsYouFerrets(status)).toEqual(['alive']);
      expect(wardenHomeNeeds(status).map(line => line.title)).toEqual(['A ferret looks stuck']);
    });

    it('does not ask for an OK when the flag standing now is of another kind than the held act', () => {
      const status = wardenStatus({
        flags: [wardenFlag({ kind: 'dead_monitor' })],
        actions: [wardenAction({ outcome: 'held', anomalyKind: 'agent_frozen' })],
      });
      expect(wardenHomeNeeds(status).map(line => line.title)).toEqual(['A ferret looks stuck']);
    });

    it('still asks for the OK of a real held act on a standing flag', () => {
      const status = wardenStatus({
        flags: [wardenFlag({ kind: 'dead_monitor' })],
        actions: [wardenAction({ action: 'stop', outcome: 'held', anomalyKind: 'dead_monitor' }), revive],
      });
      expect(wardenHomeNeeds(status)).toMatchObject([
        {
          kind: 'ferret',
          title: 'A ferret waits for your OK',
          why: 'The Warden wants to act on it, and needs you to say yes.',
        },
      ]);
    });

    it('still shows a ferret a person DRIVES that really waits at a question left for the owner: ONE line, the Warden notice’s own words (a ferret that works alone has no Warden notice: Conversation’s own task keeps it on Home)', () => {
      // "Left for you: ..." and the unread question are held rows of refuse_command with no kind; the daemon hands the same prompt to the
      // notice path (tell: true), which raises the ferret notice. The vague line must not stand in front of it, and must not say it twice.
      const notice = {
        id: 'ferret-notice-1',
        ferret: FerretIdSchema.parse('sess-1'),
        title: 'Zoe waits at a permission question',
        why: 'Open its terminal and answer it.',
        since: InstantSchema.parse('2026-07-31T10:00:00.000Z'),
      };
      for (const detail of [
        'Left for you: not on the short list.',
        'Left for you: on the short list, but the screen is not one it may press Yes on.',
        'Left for you: the Warden has said no to this ferret too often.',
        'Left for you: the key was sent and the question is still on screen.',
        'The question on this ferret’s screen could not be read; it stays for you.',
      ]) {
        const status = wardenStatus({
          actions: [wardenAction({ action: 'refuse_command', outcome: 'held', detail })],
          ferretNotices: [notice],
        });
        expect(wardenHomeNeeds(status)).toMatchObject([
          { kind: 'ferret-notice', ferret: 'sess-1', title: 'Zoe waits at a permission question' },
        ]);
      }
    });
  });

  it('draws an open notice that wants the owner, and only that', () => {
    const notice = (id: string, needsOwner: boolean) => ({
      id,
      title: id,
      why: 'Less than 1 GB is free.',
      howToResolve: 'Free some.',
      since: InstantSchema.parse('2026-07-31T10:00:00.000Z'),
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

  it('is the owner’s choice, not amber, when they switched the checks off', () => {
    expect(wardenFootFact(wardenStatus({ config: wardenConfig({ enabled: false }) }), NOW)).toEqual({
      tone: 'off',
      words: 'Ferret checks are off',
    });
  });

  it('says when it last checked while only a deciding step is off, and warns, in other words, when late or never checked', () => {
    const deciding = wardenStatus({ lastSweepAt: SWEPT });
    expect(
      wardenFootFact(
        { ...deciding, triage: { ...deciding.triage, jev: { configured: true, active: false, reason: 'disabled' } } },
        NOW,
      ),
    ).toEqual({ tone: 'ok', words: 'Ferrets checked 1 min ago' });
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

describe('the first page places', () => {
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

describe('a notice about a ferret on the first page', () => {
  const notice = {
    id: 'A7',
    ferret: 'zoe',
    title: 'Zoe is waiting on a trust prompt',
    why: 'Open its terminal and choose.',
    since: '2026-07-31T10:00:00.000Z',
  };

  it('is said though its ferret has a flag that gets no line, because it waits in the queue', () => {
    const status = wardenStatus({
      flags: [wardenFlag({ ferret: 'zoe' })],
      investigations: [{ id: 'queued:zoe', state: 'queued', target: 'zoe' }],
      ferretNotices: [notice],
    } as never);
    expect(wardenHomeNeeds(status).map(line => line.title)).toEqual(['Zoe is waiting on a trust prompt']);
  });

  it('is never cut: the Warden page does not list these', () => {
    const ferretNotices = Array.from({ length: 9 }, (_, at) => ({
      ...notice,
      id: `A${String(at)}`,
      ferret: `f${String(at)}`,
    }));
    const lines = wardenHomeNeeds(wardenStatus({ ferretNotices } as never));
    expect(lines).toHaveLength(9);
    expect(lines.some(line => line.kind === 'more')).toBe(false);
  });

  it('is headed by the title the ferret list shows, with the Warden’s sentence under it', async () => {
    const asked: string[] = [];
    const client = {
      call: async (route: string) => {
        asked.push(route);
        if (route === 'GET /v1/warden/status') return wardenStatus({ ferretNotices: [notice] } as never);
        return [
          {
            id: 'zoe',
            name: 'zoe',
            title: 'Fix the login loop',
            role: 'lead',
            harness: 'claude-code',
            runner: 'tmux',
            folder: '/work/login',
            state: 'working',
            createdAt: '2026-07-31T10:00:00.000Z',
            stateAt: '2026-07-31T10:00:00.000Z',
          },
        ];
      },
    } as never;
    const view = await draw(client);
    try {
      await settle();
      const line = view.container.querySelector('.fy-need')?.textContent ?? '';
      expect(line).toStartWith('Fix the login loop');
      expect(line).toContain('It is waiting on a trust prompt. Open its terminal and choose.');
      expect(line).not.toContain('Zoe');
      expect(asked.filter(route => route === 'GET /v1/ferrets')).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('keeps the callsign when the list has no title for it, and never says the name twice', () => {
    const [line] = wardenHomeNeeds(wardenStatus({ ferretNotices: [notice] } as never));
    if (line === undefined) throw new Error('no line');
    expect(titledNeed(line, new Map())).toBe(line);
    expect(titledNeed(line, new Map([['zoe', { title: 'Zoe', callsign: 'Zoe' }]]))).toBe(line);
    // A sentence that does not start with the callsign stays whole.
    const other = titledNeed(
      { ...line, title: 'Zoey is waiting' },
      new Map([['zoe', { title: 'Fix it', callsign: 'Zoe' }]]),
    );
    expect(other.why).toStartWith('Zoey is waiting.');
  });

  it('says once what the daemon says twice: its why starts with the notice’s own sentence', () => {
    const title = 'Zoe is waiting on a trust prompt in Claude Code';
    const why = `${title}; open its terminal to read and choose.`;
    const [line] = wardenHomeNeeds(wardenStatus({ ferretNotices: [{ ...notice, title, why }] } as never));
    if (line === undefined) throw new Error('no line');
    expect(line.why).toBe('Open its terminal to read and choose.');
    expect(titledNeed(line, new Map([['zoe', { title: 'Fix the login loop', callsign: 'Zoe' }]]))).toMatchObject({
      title: 'Fix the login loop',
      why: 'It is waiting on a trust prompt in Claude Code. Open its terminal to read and choose.',
    });
  });

  it('is closed by Dismiss, which then reads the status again; a refusal offers another try', async () => {
    const sent: { route: string; init: unknown }[] = [];
    let open = true;
    let refuse = true;
    const client = {
      call: async (route: string, init: unknown) => {
        sent.push({ route, init });
        if (route === 'GET /v1/warden/status') return wardenStatus({ ferretNotices: open ? [notice] : [] } as never);
        if (refuse) throw new Error('no');
        open = false;
        return {};
      },
    } as never;
    const view = await draw(client);
    const button = () => [...view.container.querySelectorAll('button')].at(-1);
    try {
      await settle();
      expect(button()?.textContent).toBe('Dismiss');
      await interact(async () => button()?.click());
      await settle();
      expect(button()?.textContent).toBe('Try again');
      refuse = false;
      await interact(async () => button()?.click());
      await settle();
      expect(sent.find(each => each.route === 'POST /v1/ferrets/:ferretId/agenda')?.init).toMatchObject({
        params: { ferretId: 'zoe' },
        body: { action: 'resolve', id: 'A7' },
      });
      expect(view.container.querySelector('.fy-need')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
