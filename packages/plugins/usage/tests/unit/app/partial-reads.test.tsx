/**
 * A PARTIAL ANSWER IS READ ON AFTER 5 s, with the event feed connected. The daemon says `live: false` for a running ferret it has
 * not read to its end, so the page cannot tell from `live` that it should look again soon; without this it waited the feed's
 * minute. Three cases the review named: Time partial, Pack with a partial lane, Pack with an unread lane. And the control: a
 * complete answer of a ferret that does not run waits the minute.
 */
import { describe, expect, it } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { startFilters } from '../../../app/features/time/flame-model.ts';
import { PackView } from '../../../app/features/time/pack-view.tsx';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import type { UsageClient } from '../../../app/shell.ts';
import { fakeClient } from './support/client.ts';
import { startClosed } from './support/folds.ts';
import { heldDaemon } from './support/held-client.ts';
import { pageClock } from './support/page-clock.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import { timePack } from './support/time-pack.ts';

const TIME = 'GET /v1/ferrets/:ferretId/time';
const clock = pageClock();
startClosed();

/** The same client, with the event feed connected: without the rule the page would wait 60 s. */
const withFeed = <C extends UsageClient>(client: C): C => ({
  ...client,
  subscribe: () => () => undefined,
  feed: { isLive: () => true, subscribeLive: () => () => undefined },
});

const timeReads = async (answer: unknown, waitMs: number): Promise<number> => {
  const base = fakeClient({ [TIME]: () => answer });
  const view = await mount(<TimePanel client={withFeed(base)} subject={FERRET} />);
  await clock.wait(waitMs);
  await view.unmount();
  return base.calls.length;
};

const packReads = async (pack: ReturnType<typeof timePack>, waitMs: number): Promise<number> => {
  const base = heldDaemon(() => pack);
  const view = await mount(
    <PackView
      client={withFeed(base)}
      left={startFilters()}
      onLeft={() => undefined}
      open={() => undefined}
      shown
      subject="f-milo"
      unit="time"
    />,
  );
  await clock.wait(waitMs);
  await view.unmount();
  return base.asked.length + base.called.length;
};

describe('usage#0 a partial answer is read on after 5 s, feed connected', () => {
  it('Time: status partial, live false', async () => {
    const partial = { ...timeAnalysis(), status: 'partial', live: false, cut: ['time'], note: 'The end was not read.' };
    expect(await timeReads(partial, 5_300)).toBeGreaterThanOrEqual(2);
  });

  it('Time: a complete answer of a ferret that does not run waits the minute', async () => {
    const complete = { ...timeAnalysis(), status: 'read', live: false, cut: [] };
    expect(await timeReads(complete, 5_300)).toBe(1);
  });

  it('Pack: a lane read in part', async () => {
    const base = timePack();
    const pack = timePack({ lanes: base.lanes.map((lane, at) => (at === 1 ? { ...lane, status: 'partial' } : lane)) });
    expect(await packReads(pack, 5_300)).toBeGreaterThanOrEqual(2);
  });

  it('Pack: a lane not reached (the read limit came first)', async () => {
    const base = timePack();
    const pack = timePack({ lanes: base.lanes.map((lane, at) => (at === 1 ? { ...lane, status: 'unread' } : lane)) });
    expect(await packReads(pack, 5_300)).toBeGreaterThanOrEqual(2);
  });

  it('Pack: every lane read to its end waits the minute', async () => {
    expect(await packReads(timePack(), 5_300)).toBe(1);
  });
});
