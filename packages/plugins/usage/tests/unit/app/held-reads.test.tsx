import { describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { interact, mount } from '@ferretry/app/testing';
import { ContextPanel } from '../../../app/features/context/context-panel.tsx';
import { fetchContext } from '../../../app/features/context/context-api.ts';
import { growLive } from '../../../app/features/time/pack-model.ts';
import { startFilters } from '../../../app/features/time/flame-model.ts';
import { PackView } from '../../../app/features/time/pack-view.tsx';
import { fetchPack } from '../../../app/features/time/time-api.ts';
import { DaemonCallError } from '../../../app/shell.ts';
import { contextAnalysis, IDS } from './support/context-analysis.ts';
import { heldDaemon } from './support/held-client.ts';
import { mountOpened, startClosed } from './support/folds.ts';
import { pageClock } from './support/page-clock.ts';
import { timePack } from './support/time-pack.ts';

const CONTEXT = 'GET /v1/ferrets/:ferretId/context';
const PACK = 'GET /v1/ferrets/:ferretId/time/pack';
const clock = pageClock();
startClosed();

const daemon = () =>
  heldDaemon((route, _params, query) =>
    route === CONTEXT ? contextAnalysis(query?.scope === 'self' ? 'self' : 'pack') : timePack(),
  );
const POLL = { fresh: false, press: false } as const;
const min = (ms: number | null | undefined): number => (ms ?? 0) / 60_000;
/** A pack whose lead ferret is still running, as a real answer has it: no breakdown on a live lane. */
const live = () => {
  const base = timePack();
  return timePack({
    lanes: base.lanes.map(lane => (lane.ferret === base.ferret ? { ...lane, live: true, breakdown: undefined } : lane)),
  });
};

describe('usage#0 Context and Pack ask "did anything change?"', () => {
  it('sends the tag it holds on the second read, and an unchanged answer is the SAME parsed object', async () => {
    const client = daemon();
    const first = await fetchContext(client, IDS.mara, 'pack', POLL);
    expect(first.unchanged).toBe(false);
    expect(client.asked[0]?.init?.ifNoneMatch).toBeUndefined();
    const second = await fetchContext(client, IDS.mara, 'pack', POLL);
    expect(client.asked[1]?.init?.ifNoneMatch).toBe(`"${CONTEXT}|{"scope":"pack"}|v1"`);
    expect(second.unchanged).toBe(true);
    expect(second.value).toBe(first.value);
    // A changed answer is a new object with a new tag.
    client.state.version = 2;
    const third = await fetchContext(client, IDS.mara, 'pack', POLL);
    expect(third.unchanged).toBe(false);
    expect(third.value).not.toBe(first.value);
  });

  it('keeps quiet and the abort signal on the tagged read', async () => {
    const client = daemon();
    const controller = new AbortController();
    await fetchContext(client, IDS.mara, 'pack', POLL, controller.signal);
    await fetchPack(client, IDS.mara, controller.signal);
    for (const ask of client.asked) expect(ask.init).toMatchObject({ quiet: true, signal: controller.signal });
  });

  it('reads whole, with no tag, what a person asked for: Recompute (fresh=1) and Try again', async () => {
    const client = daemon();
    await fetchContext(client, IDS.mara, 'pack', POLL);
    await fetchContext(client, IDS.mara, 'pack', { fresh: true, press: false });
    await fetchContext(client, IDS.mara, 'pack', { fresh: false, press: true });
    await fetchPack(client, IDS.mara);
    await fetchPack(client, IDS.mara, undefined, true);
    expect(client.called.map(each => each.route)).toEqual([CONTEXT, CONTEXT, PACK]);
    expect((client.called[0]!.init as { query: Record<string, string> }).query).toEqual({
      scope: 'pack',
      fresh: '1',
    });
    for (const each of client.called) expect((each.init as { quiet: boolean }).quiet).toBe(true);
    // Only the two first polls were tagged reads (and had nothing to send yet): neither press went through the tag.
    expect(client.asked.map(ask => ask.route)).toEqual([CONTEXT, PACK]);
    expect(client.asked.every(ask => ask.init?.ifNoneMatch === undefined)).toBe(true);
  });

  it('a Recompute REPLACES what is held: the next poll shows the new figures, though the daemon still names the old tag', async () => {
    let usd = 19_570_000;
    const client = heldDaemon((_route, _params, query) => {
      const base = contextAnalysis('pack');
      return {
        ...base,
        kpis: { ...base.kpis, cost: { ...base.kpis.cost, usdMicros: query?.fresh === '1' ? 71_400_000 : usd } },
      };
    });
    await fetchContext(client, IDS.mara, 'pack', POLL);
    // The recompute is read whole; the daemon, as laurel found, keeps naming the SAME tag after it, with the new figure under it.
    usd = 71_400_000;
    const pressed = await fetchContext(client, IDS.mara, 'pack', { fresh: true, press: false });
    expect(pressed.value.kpis.cost.usdMicros).toBe(71_400_000);
    client.state.version = 1;
    const next = await fetchContext(client, IDS.mara, 'pack', POLL);
    expect(client.asked.at(-1)?.init?.ifNoneMatch).toBe('"pressed"');
    expect(next.value.kpis.cost.usdMicros).toBe(71_400_000);
    expect(next.unchanged).toBe(false);
    // And after that the polls are tagged again.
    expect((await fetchContext(client, IDS.mara, 'pack', POLL)).unchanged).toBe(true);
  });

  it('holds each scope, and each ferret, as its own read', async () => {
    const client = daemon();
    await fetchContext(client, IDS.mara, 'pack', POLL);
    await fetchContext(client, IDS.mara, 'self', POLL);
    await fetchContext(client, 'someone-else', 'pack', POLL);
    expect(client.asked.map(ask => ask.init?.ifNoneMatch)).toEqual([undefined, undefined, undefined]);
    expect((await fetchContext(client, IDS.mara, 'self', POLL)).unchanged).toBe(true);
  });

  it('drops what it held when the device no longer holds the grant', async () => {
    const client = daemon();
    await fetchContext(client, IDS.mara, 'pack', POLL);
    client.state.refuse = new DaemonCallError(403, 'grant_not_granted', 'Not granted.');
    await expect(fetchContext(client, IDS.mara, 'pack', POLL)).rejects.toBeInstanceOf(DaemonCallError);
    client.state.refuse = undefined;
    const again = await fetchContext(client, IDS.mara, 'pack', POLL);
    expect(client.asked.at(-1)?.init?.ifNoneMatch).toBeUndefined();
    expect(again.unchanged).toBe(false);
  });

  it('works as it did against a daemon that names nothing: every answer is whole', async () => {
    const client = daemon();
    client.state.tagged = false;
    const first = await fetchContext(client, IDS.mara, 'pack', POLL);
    const second = await fetchContext(client, IDS.mara, 'pack', POLL);
    expect([first.unchanged, second.unchanged]).toEqual([false, false]);
    expect(client.asked.every(ask => ask.init?.ifNoneMatch === undefined)).toBe(true);
    // And a client with no conditional read at all is read through call.
    const plain = { call: client.call } as typeof client;
    expect((await fetchContext(plain, IDS.mara, 'pack', POLL)).unchanged).toBe(false);
  });

  it('says "up to date" from the page clock after a 304 and draws nothing again', async () => {
    const client = daemon();
    const view = await mountOpened(<ContextPanel client={client} subject={IDS.mara} initialScope="pack" />);
    await clock.wait(50);
    const strip = view.container.querySelector('[data-fold]');
    expect(view.container.textContent).toContain('computed ');
    await clock.wait(5_100);
    expect(client.asked.at(-1)?.init?.ifNoneMatch).toBeDefined();
    expect(view.container.textContent).toContain('up to date just now');
    expect(view.container.querySelector('[data-fold]')).toBe(strip);
    await interact(async () => await clock.wait(60_000));
    expect(view.container.textContent).toContain('up to date');
    view.unmount();
  });
});

describe('usage#0 Context keeps its numbers when a background read fails', () => {
  const opened = async () => {
    const client = daemon();
    const view = await mountOpened(<ContextPanel client={client} subject={IDS.mara} initialScope="pack" />);
    await clock.wait(50);
    return { client, view };
  };
  const text = (view: { container: HTMLElement }): string => view.container.textContent ?? '';

  it('read, fail: the figures and the open sections are still there, it says since when, and a good read clears it', async () => {
    const { client, view } = await opened();
    expect(text(view)).toContain('$19.57');
    expect(view.container.querySelector('[data-context-stale]')).toBeNull();
    client.state.refuse = new DaemonCallError(500, 'daemon_broke', 'The daemon broke.');
    await clock.wait(5_100);
    expect(text(view)).toContain('$19.57');
    expect(view.container.querySelector('[data-fold][data-open]')).not.toBeNull();
    expect(view.container.querySelector('[data-context-stale]')?.textContent).toMatch(
      /^Not updated since \d{1,2}:\d{2} [AP]M: /u,
    );
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    // The next good read, a 304 here, clears it.
    client.state.refuse = undefined;
    await clock.wait(5_100);
    expect(view.container.querySelector('[data-context-stale]')).toBeNull();
    expect(text(view)).toContain('$19.57');
    view.unmount();
  });

  it('read, the right taken away: the figures are gone, and the sentence says why', async () => {
    const { client, view } = await opened();
    expect(text(view)).toContain('$19.57');
    client.state.refuse = new DaemonCallError(403, 'grant_not_granted', 'This device may not read this.');
    await clock.wait(5_100);
    expect(text(view)).not.toContain('$19.57');
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('This device may not read this.');
    view.unmount();
  });

  it('read, the unlock runs out: a locked device keeps what it held, and says since when (owner ruling !A697)', async () => {
    const { client, view } = await opened();
    client.state.refuse = new DaemonCallError(401, 'unlock_required', 'Unlock this machine first.');
    await clock.wait(5_100);
    expect(text(view)).toContain('$19.57');
    expect(view.container.querySelector('[data-context-stale]')).not.toBeNull();
    view.unmount();
  });

  it('another ferret after a failed read never shows the first one’s figures', async () => {
    const client = daemon();
    let go: (id: string) => void = () => undefined;
    const Host = () => {
      const [subject, set] = useState<string>(IDS.mara);
      go = set;
      return <ContextPanel client={client} subject={subject} initialScope="pack" />;
    };
    const view = await mountOpened(<Host />);
    await clock.wait(50);
    expect(text(view)).toContain('$19.57');
    client.state.refuse = new DaemonCallError(500, 'daemon_broke', 'The daemon broke.');
    await interact(() => go(IDS.tobi));
    await clock.wait(100);
    expect(text(view)).not.toContain('$19.57');
    view.unmount();
  });

  it('Try again on the page asks whole, with no tag (a poll before it did)', async () => {
    const client = daemon();
    client.state.refuse = new DaemonCallError(500, 'daemon_broke', 'The daemon broke.');
    const view = await mountOpened(<ContextPanel client={client} subject={IDS.mara} initialScope="pack" />);
    await clock.wait(50);
    client.state.refuse = undefined;
    const before = client.asked.length;
    const again = [...view.container.querySelectorAll('button')].find(b => /try again/iu.test(b.textContent ?? ''));
    if (again === undefined) throw new Error('no Try again button');
    await interact(() => again.click());
    await clock.wait(100);
    expect(client.called.length).toBeGreaterThan(0);
    expect(client.asked.length).toBe(before);
    expect(text(view)).toContain('$19.57');
    view.unmount();
  });

  it('a busy daemon is asked again and the page stays, unmarked; nothing read yet is still the sentence', async () => {
    const { client, view } = await opened();
    client.state.refuse = new DaemonCallError(503, 'context_busy', 'Busy reading another ferret.');
    await clock.wait(5_100);
    expect(text(view)).toContain('$19.57');
    expect(view.container.querySelector('[data-context-stale]')).toBeNull();
    view.unmount();
    const never = daemon();
    never.state.refuse = new DaemonCallError(500, 'daemon_broke', 'The daemon broke.');
    const empty = await mountOpened(<ContextPanel client={never} subject={IDS.mara} initialScope="pack" />);
    await clock.wait(50);
    expect(empty.container.querySelector('[role="alert"]')?.textContent).toContain('The daemon broke.');
    empty.unmount();
  });
});

describe('usage#0 Pack: what a refusal takes away, and what the page clock does', () => {
  const pack = async (client: ReturnType<typeof daemon>) => {
    const view = await mount(
      <PackView
        client={client}
        left={startFilters()}
        onLeft={() => undefined}
        open={() => undefined}
        pollMs={5_000}
        shown
        subject="f-milo"
        unit="time"
      />,
    );
    await clock.wait(50);
    return view;
  };
  const text = (view: { container: HTMLElement }): string =>
    (view.container.textContent ?? '').replaceAll('\u00a0', ' ');

  it('the right taken away clears the figures; an unlock that ran out keeps them with "Not updated since"', async () => {
    const gone = daemon();
    const view = await pack(gone);
    expect(text(view)).toContain('6 ferrets.');
    gone.state.refuse = new DaemonCallError(403, 'grant_not_granted', 'This device may not read this.');
    await clock.wait(5_100);
    expect(text(view)).not.toContain('6 ferrets.');
    view.unmount();

    const locked = daemon();
    const kept = await pack(locked);
    locked.state.refuse = new DaemonCallError(401, 'unlock_required', 'Unlock this machine first.');
    await clock.wait(5_100);
    expect(text(kept)).toContain('6 ferrets.');
    expect(kept.container.querySelector('[data-time-stale]')?.textContent).toContain('Not updated since');
    kept.unmount();
  });

  it('Try again on the Pack asks whole, with no tag', async () => {
    const client = daemon();
    client.state.refuse = new DaemonCallError(500, 'daemon_broke', 'The daemon broke.');
    const view = await pack(client);
    client.state.refuse = undefined;
    const before = client.asked.length;
    const again = [...view.container.querySelectorAll('button')].find(b => /try again/iu.test(b.textContent ?? ''));
    if (again === undefined) throw new Error('no Try again button');
    await interact(() => again.click());
    await clock.wait(100);
    expect(client.called.some(call => call.route === PACK)).toBe(true);
    expect(client.asked.length).toBe(before);
    view.unmount();
  });

  it('a device clock set forward or back asks for the whole pack once, so the running bar is true again', async () => {
    const client = heldDaemon(() => live());
    const first = await fetchPack(client, IDS.mara);
    const was = Date.now;
    try {
      Date.now = () => was() + 3_600_000;
      const polled = await fetchPack(client, IDS.mara);
      // The tag was not sent as unchanged: the page asked whole and drew the daemon's own edge, not an hour of growth.
      expect(min(polled.lanes[0]?.to)).toBe(min(first.lanes[0]?.to));
      expect(client.called.some(call => call.route === PACK)).toBe(true);
    } finally {
      Date.now = was;
    }
  });
});

describe("usage#0 Pack with the flame chart's breakdown is its own held read", () => {
  it('asks with the tag and the breakdown in the key; Try again is whole; a grant refusal clears it', async () => {
    const client = daemon();
    await fetchPack(client, IDS.mara, undefined, false, true);
    // The plain pack is another key: it has nothing held yet, so it sends no tag.
    await fetchPack(client, IDS.mara);
    expect(client.asked.map(ask => [ask.init?.query, ask.init?.ifNoneMatch !== undefined])).toEqual([
      [{ breakdown: '1' }, false],
      [undefined, false],
    ]);
    // The same breakdown read again sends its own tag and an unchanged answer is the same object.
    const first = await fetchPack(client, IDS.mara, undefined, false, true);
    const second = await fetchPack(client, IDS.mara, undefined, false, true);
    expect(client.asked.at(-1)?.init).toMatchObject({ query: { breakdown: '1' }, quiet: true });
    expect(client.asked.at(-1)?.init?.ifNoneMatch).toBeDefined();
    expect(second).toBe(first);
    // Try again with the breakdown: whole (a plain call carrying the breakdown), no tag.
    const before = client.asked.length;
    await fetchPack(client, IDS.mara, undefined, true, true);
    expect(client.asked.length).toBe(before);
    expect(client.called.at(-1)?.init).toMatchObject({ query: { breakdown: '1' }, quiet: true });
    // A grant refusal drops what was held under that key: the next read sends no tag.
    client.state.refuse = new DaemonCallError(403, 'grant_not_granted', 'Not granted.');
    await expect(fetchPack(client, IDS.mara, undefined, false, true)).rejects.toBeInstanceOf(DaemonCallError);
    client.state.refuse = undefined;
    await fetchPack(client, IDS.mara, undefined, false, true);
    expect(client.asked.at(-1)?.init?.ifNoneMatch).toBeUndefined();
  });
});

describe('usage#0 a pack that is still running keeps growing after a 304', () => {
  it('grows the last bar, its total and the wall by the time on the page clock; a stopped pack stays the same object', () => {
    const pack = live();
    const lane = pack.lanes[0]!;
    const grown = growLive(pack, 90_000);
    const grownLane = grown.lanes[0]!;
    expect(grownLane.to).toBe((lane.to ?? 0) + 90_000);
    expect(grownLane.spans.at(-1)?.to).toBe((lane.spans.at(-1)?.to ?? 0) + 90_000);
    expect(grownLane.totals.reduce((sum, total) => sum + total.ms, 0)).toBe(
      lane.totals.reduce((sum, total) => sum + total.ms, 0) + 90_000,
    );
    expect(grown.wallMs).toBe(Math.max(pack.wallMs, grownLane.to ?? 0));
    // Not live: the very same object. Nothing elapsed: the same object.
    const stopped = timePack();
    expect(growLive(stopped, 90_000)).toBe(stopped);
    expect(growLive(pack, 0)).toBe(pack);
    // The other lanes are not touched.
    expect(grown.lanes[1]).toBe(pack.lanes[1]!);
  });

  it('grows only a live lane without a breakdown: a stopped one never, and one with a breakdown never', () => {
    const base = timePack();
    const [one, two, ...rest] = base.lanes;
    const stoppedNoBreakdown = { ...one!, live: false, breakdown: undefined };
    const liveNoBreakdown = { ...two!, live: true, breakdown: undefined };
    const liveWithBreakdown = { ...rest[0]!, live: true };
    const mixed = { ...base, lanes: [stoppedNoBreakdown, liveNoBreakdown, liveWithBreakdown] };
    const grown = growLive(mixed, 60_000);
    expect(grown.lanes[0]).toBe(mixed.lanes[0]!);
    expect(grown.lanes[2]).toBe(mixed.lanes[2]!);
    expect(grown.lanes[1]?.to).toBe((mixed.lanes[1]?.to ?? 0) + 60_000);
  });

  it('is told from the page clock, not the daemon computedAt: a 304 a minute later reaches a minute further', async () => {
    const client = heldDaemon(() => live());
    const first = await fetchPack(client, IDS.mara);
    await interact(async () => await clock.wait(60_000));
    const second = await fetchPack(client, IDS.mara);
    expect(client.asked[1]?.init?.ifNoneMatch).toBeDefined();
    expect((second.lanes[0]?.to ?? 0) - (first.lanes[0]?.to ?? 0)).toBe(60_000);
    // A stopped pack stays the same object, however long ago.
    const stopped = heldDaemon(() => timePack());
    const a = await fetchPack(stopped, IDS.mara);
    await interact(async () => await clock.wait(60_000));
    expect(await fetchPack(stopped, IDS.mara)).toBe(a);
  });
});
