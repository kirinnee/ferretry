import { describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import type { LiveCost } from '../../../contract/index.ts';
import { DaemonUsageStore, daemonUsagePort } from '../../../app/lib/usage-store.ts';
import { FerretUsageInfoPanel } from '../../../app/shell/info-usage.tsx';
import { rawResponse, rawRow } from './support/analytics-rows.ts';
import { fakeClient } from './support/client.ts';

const fig = (usdMicros: number, unpricedCalls = 0) => ({
  usdMicros,
  calls: unpricedCalls === 0 ? 1 : 4,
  unpricedCalls,
});
const windows = (hour: number, day: number, week: number, unpriced = 0) => ({
  '1h': fig(hour, unpriced),
  '24h': fig(day, unpriced),
  '7d': fig(week, unpriced),
});
const own = (patch: Partial<LiveCost['sessions'][number]> = {}): LiveCost['sessions'][number] => ({
  id: 'f1' as never,
  name: 'wren',
  lead: 'f1' as never,
  login: 'Marin',
  state: 'working',
  status: 'read',
  windows: windows(120_000, 1_500_000, 9_000_000),
  total: { usdMicros: 14_000_000, calls: 9, unpricedCalls: 0 },
  ...patch,
});
const cost = (sessions: LiveCost['sessions'], extra: Partial<LiveCost> = {}): LiveCost => ({
  v: 1,
  computedAt: '2026-12-21T10:00:00.000Z',
  estimate: true,
  note: 'An API-equivalent estimate: each call’s tokens at list prices, not a bill.',
  windows: windows(120_000, 1_500_000, 9_000_000),
  sessions,
  leads: [],
  logins: [],
  models: [],
  coverage: {
    sessions: sessions.length,
    read: sessions.length,
    pending: 0,
    unreadable: 0,
    omitted: 0,
    partial: 0,
    notAsked: 0,
  },
  ...extra,
});

const shown = async (answer: unknown) => {
  const client = fakeClient({
    'GET /v1/usage/insights': () => rawResponse([rawRow({ id: 'f1', turns: 3 })]),
    'GET /v1/usage': {},
    ...(answer === undefined ? {} : { 'GET /v1/usage/cost': answer }),
  });
  const store = new DaemonUsageStore(daemonUsagePort(client), { pollMs: 60_000, isHidden: () => true });
  const view = await mount(
    <FerretUsageInfoPanel client={client} store={store} now={() => 1_700_000_000_000} subject="f1" />,
  );
  try {
    await interact(async () => await new Promise(done => setTimeout(done, 30)));
    return { text: view.container.textContent ?? '', calls: client.calls };
  } finally {
    await view.unmount();
  }
};

describe('Info › Usage: what this ferret is spending as it runs', () => {
  it('draws the last hour, day and week and the run so far, every figure marked as an estimate', async () => {
    const { text, calls } = await shown(cost([own()]));
    expect(text).not.toContain('some calls had no price');
    expect(text).toContain('Spend now · estimate');
    for (const part of ['Last hour', '~$0.12', 'Last day', '~$1.50', 'Last week', '~$9.00', 'Run so far', '~$14.00'])
      expect(text).toContain(part);
    expect(calls.find(call => call.route === 'GET /v1/usage/cost')?.query).toEqual({ under: 'f1' });
  });

  it('adds the pack’s last day when the ferret has helpers below it', async () => {
    const { text } = await shown(
      cost([own(), own({ id: 'f2' as never, name: 'kid' })], { windows: windows(300_000, 2_000_000, 12_000_000) }),
    );
    expect(text).toContain('With helpers');
    expect(text).toContain('~$2.00');
  });

  it('marks a figure with unpriced calls as a floor', async () => {
    const { text } = await shown(cost([own({ windows: windows(120_000, 1_500_000, 9_000_000, 2) })]));
    expect(text).toContain('~$0.12*');
    expect(text).toContain('2 of 4 priced');
    expect(text).toContain(
      '* a floor: some calls had no price, some sessions are not counted yet or only partly read, or a long session lost its oldest detail.',
    );
  });

  it('marks only the window that lost calls to the cell cap as a floor, and says why', async () => {
    const why = 'its figure for the last 7d is a floor, marked *; its run so far still counts every call.';
    const { text } = await shown(
      cost([own({ floor: ['7d'] })], { floor: ['7d'], coverage: { ...cost([]).coverage, why } }),
    );
    expect(text).toContain('~$9.00*');
    expect(text).not.toContain('~$1.50*');
    expect(text).not.toContain('~$0.12*');
    expect(text).toContain(why);
  });

  it('says why there is no number for a ferret not read yet, never a zero', async () => {
    const { text } = await shown(
      cost([own({ status: 'pending', note: 'Not read yet: queued.', total: null, windows: windows(0, 0, 0) })]),
    );
    expect(text).toContain('Not read yet: queued.');
    expect(text).not.toContain('Last hour');
  });

  it('says the machine cannot give it when the daemon has no answer, and keeps the rest of the card', async () => {
    const { text } = await shown(undefined);
    expect(text).toContain('not available from this machine');
    expect(text).toContain('Turns');
  });

  it('says there is no figure, never $0, when calls ran and none could be priced', async () => {
    const none = { usdMicros: 0, calls: 5, unpricedCalls: 5 };
    const { text } = await shown(
      cost([own({ windows: { '1h': none, '24h': none, '7d': none }, total: none })], {
        windows: { '1h': none, '24h': none, '7d': none },
      }),
    );
    expect(text).toContain('no list price for these 5 calls');
    expect(text).toContain('No list price: calls ran and none had a price in the catalog');
    expect(text).not.toContain('~$0');
  });

  it('marks the helpers’ total as a floor, and says why, while a helper is not read yet', async () => {
    const { text } = await shown(
      cost([own(), own({ id: 'f2' as never, name: 'kid', status: 'pending', total: null })], {
        windows: windows(300_000, 2_000_000, 12_000_000),
        coverage: {
          sessions: 2,
          read: 1,
          pending: 1,
          unreadable: 0,
          omitted: 0,
          partial: 0,
          notAsked: 0,
          why: '1 of 2 sessions are not read yet or cannot be read; their cost is not in these totals.',
        },
      }),
    );
    expect(text).toContain('~$2.00*');
    expect(text).toContain('their cost is not in these totals');
  });

  it('says there is no figure, with the reason, when the read paused before its first counted call', async () => {
    const zero = { usdMicros: 0, calls: 0, unpricedCalls: 0 };
    const note = 'Reading paused: the next transcript record is incomplete or too large.';
    const { text } = await shown(
      cost([own({ status: 'partial', note, windows: { '1h': zero, '24h': zero, '7d': zero }, total: zero })], {
        windows: { '1h': zero, '24h': zero, '7d': zero },
        coverage: {
          sessions: 1,
          read: 1,
          partial: 1,
          pending: 0,
          unreadable: 0,
          omitted: 0,
          notAsked: 0,
          why: '1 of 1 sessions is only partly read, so there is no figure yet rather than a zero.',
        },
      }),
    );
    expect(text).toContain('not counted yet');
    expect(text).toContain(note);
    expect(text).toContain('only partly read');
    expect(text).not.toContain('~$0');
  });

  it('marks what a partly read ferret has counted so far as a floor, and says it is partly read', async () => {
    const { text } = await shown(
      cost([own({ status: 'partial', note: 'Read 40% of its transcript so far; the rest is being read.' })], {
        coverage: {
          sessions: 1,
          read: 1,
          partial: 1,
          pending: 0,
          unreadable: 0,
          omitted: 0,
          notAsked: 0,
          why: '1 of 1 sessions is only partly read; its figures are a floor.',
        },
      }),
    );
    expect(text).toContain('~$0.12*');
    expect(text).toContain('~$14.00*');
    expect(text).toContain('Read 40% of its transcript so far');
    expect(text).toContain('* a floor:');
    expect(text).toContain('partly read');
  });
});
