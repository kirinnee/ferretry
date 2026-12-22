import { describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { ContextPanel } from '../../../app/features/context/context-panel.tsx';
import { fetchContext } from '../../../app/features/context/context-api.ts';
import { growLive } from '../../../app/features/time/pack-model.ts';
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
    for (const refusal of [
      new DaemonCallError(403, 'grant_not_granted', 'This device may not read this.'),
      new DaemonCallError(401, 'unlock_required', 'Unlock this machine first.'),
    ]) {
      const { client, view } = await opened();
      expect(text(view)).toContain('$19.57');
      client.state.refuse = refusal;
      await clock.wait(5_100);
      expect(text(view)).not.toContain('$19.57');
      expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(refusal.message);
      view.unmount();
    }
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

describe('usage#0 a pack that is still running keeps growing after a 304', () => {
  const live = (elapsedMinutes = 0) => {
    const base = timePack();
    return timePack({
      lanes: base.lanes.map(lane =>
        lane.ferret === base.ferret
          ? { ...lane, live: true, breakdown: undefined, to: (lane.to ?? 0) + elapsedMinutes * 60_000 }
          : lane,
      ),
    });
  };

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
