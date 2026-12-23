import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { forgetFoldStores, revealFold } from '@ferretry/app/ui';
import { SystemPage } from '../../../app/features/system/system-page.tsx';
import { ferretsLine, ferretsUnknown, tilesOf, waitingLine } from '../../../app/features/system/system-model.ts';
import { insightsTimeZonePreference, DEVICE_TIME_ZONE } from '../../../app/lib/insights-time-zone.ts';
import { DaemonCallError } from '../../../app/shell.ts';
import { fakeClient, refusingClient } from './support/client.ts';
import { pageClock } from './support/page-clock.ts';
import { hour, strainedView, systemView } from './support/system-view.ts';

const ROUTE = 'GET /v1/usage/system';
const clock = pageClock();
const pause = (ms: number) => clock.wait(ms);
const text = (container: HTMLElement): string => container.textContent ?? '';
const FOLDS = ['system-ferrets', 'system-waiting', 'system-last-hour'];
/** The page with its answer; every section is opened first unless the test is about the closed page. */
const open = async (answer: unknown, opened: readonly string[] = FOLDS) => {
  for (const id of opened) revealFold('system', id);
  const client = fakeClient({ [ROUTE]: answer });
  const view = await mount(<SystemPage client={client} connection={{ daemonId: 'd' }} onNavigate={() => undefined} />);
  await pause(20);
  return { client, view };
};

describe('usage#0 System page', () => {
  // The times in the words are read in the reader's zone: pin it, so the answer does not depend on the computer's clock.
  beforeAll(() => insightsTimeZonePreference.write('UTC'));
  afterAll(() => insightsTimeZonePreference.write(DEVICE_TIME_ZONE));
  beforeEach(() => {
    window.localStorage.clear();
    forgetFoldStores();
  });

  it('says the headline, four tiles, each ferret largest first with an unread one as "Not known", and nothing waiting', async () => {
    const { view } = await open(() => systemView());
    const shown = text(view.container);
    expect(shown).toContain('All fine. 21 GB of memory free.');
    expect(tilesOf(systemView()).map(tile => `${tile.title}: ${tile.value}`)).toEqual([
      'Load: 58%',
      'Memory: 21 GB free',
      'Disk: 410 GB free',
      'Ferretry itself: 620 MB',
    ]);
    const rows = [...view.container.querySelectorAll('[data-system-ferrets] tbody tr')].map(row => row.textContent);
    expect(rows.map(row => row?.slice(0, 4))).toEqual(['nora', 'tess', 'milo', 'iris', 'well', 'juno']);
    expect(rows[5]).toContain('3.1 GB');
    expect(rows.every(row => !row?.includes('Not known'))).toBe(true);
    expect(shown).toContain('Memory is read every 30 seconds.');
    expect(shown).toContain('Memory includes files kept in memory for the ferret.');
    expect(shown).toContain('Nothing is waiting.');
    expect(view.container.querySelector('[data-problem]')).toBeNull();
  });

  it('marks only a problem tile, with a word, and lists what is held, waiting and stopped', async () => {
    const { view } = await open(() => strainedView());
    const shown = text(view.container);
    expect(shown).toContain('New automatic ferrets wait: memory is low (6% free).');
    // The hold is said once, in the headline, not again under "What is waiting".
    expect(shown.split('Ferrets you start yourself still start.')).toHaveLength(2);
    expect(
      [...view.container.querySelectorAll('[data-tile][data-problem]')].map(tile => tile.getAttribute('data-tile')),
    ).toEqual(['memory']);
    expect(view.container.querySelector('[data-tile="memory"]')?.textContent).toContain('low');
    expect(shown).toContain('Slowed');
    expect(shown).toContain('tess waits to restart');
    expect(shown).toContain('juno had a process stopped for too much memory');
    expect(shown).toContain('since Ferretry last started');
    expect(shown).not.toContain('Nothing is waiting.');
  });

  it('draws the last hour with the shared chart, says since when it is short, and hatches a reading that was not there', async () => {
    const unread = hour().map((row, index) => (index === 60 ? { ...row, diskFree: null } : row));
    const { view } = await open(() => systemView({ history: unread }));
    expect(view.container.querySelectorAll('[data-system-history] [data-analytics-chart]')).toHaveLength(3);
    expect(text(view.container)).toContain('The last hour, one point every 30 seconds.');
    const disk = view.container.querySelectorAll('[data-system-history] [data-analytics-chart]')[2] as HTMLElement;
    expect(disk.textContent).toContain('Not read at that moment');
    const short = await open(() => systemView({ history: hour(3) }));
    expect(text(short.view.container)).toMatch(/Since \d{1,2}:\d{2} [AP]M: the daemon keeps the last hour in memory/);
    const none = await open(() => systemView({ history: [] }));
    expect(text(none.view.container)).toContain('fills in as the daemon reads');
  });

  it('says "Nothing is waiting." only when every source was read, and names the one that was not', async () => {
    const unknown = await open(() =>
      systemView({ hold: null, waiting: { restarts: null, stopped: null }, ferrets: { known: false, why: 'macos' } }),
    );
    const shown = text(unknown.view.container);
    expect(shown).not.toContain('Nothing is waiting.');
    expect(shown).toContain('Not known: whether new ferrets are being held.');
    expect(shown).toContain('Not known: which ferrets wait to restart.');
    expect(shown).toContain('Not known: which ferrets had a process stopped for too much memory.');
    const read = await open(() => systemView());
    expect(text(read.view.container)).toContain('Nothing is waiting.');
  });

  it('puts what is happening now before the last hour', async () => {
    const { view } = await open(() => strainedView());
    const order = ['Each ferret now', 'What is waiting', 'Last hour', 'Settings and tools'].map(title =>
      text(view.container).indexOf(title),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order.every(at => at > 0)).toBe(true);
  });

  it('shows ten ferrets and the rest behind Show all', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({
      id: `f${String(index)}`,
      name: `ferret${String(index)}`,
      memoryBytes: 1000 - index,
      capBytes: null,
      slowed: false,
    }));
    const { view } = await open(() =>
      systemView({ ferrets: { known: true, readAt: '2026-12-22T18:41:52.000Z', fleetSlowed: false, rows } }),
    );
    expect(view.container.querySelectorAll('[data-system-ferrets] tbody tr')).toHaveLength(10);
    await interact(() =>
      (
        [...view.container.querySelectorAll('button')].find(b => b.textContent === 'Show all 12') as HTMLElement
      ).click(),
    );
    expect(view.container.querySelectorAll('[data-system-ferrets] tbody tr')).toHaveLength(12);
  });

  it('says why the per-ferret memory is not known, never a zero', async () => {
    for (const why of ['limits-off', 'macos'] as const) {
      const { view } = await open(() => systemView({ ferrets: { known: false, why } }));
      expect(view.container.querySelector('[data-system-ferrets-unknown]')?.textContent).toBe(ferretsUnknown(why));
      expect(view.container.querySelector('[data-system-ferrets]')).toBeNull();
    }
    expect(ferretsUnknown('limits-off')).toBe('Not known: ferret limits are off.');
  });

  it('says no ferret is running, and "Not known" for what the machine did not report', async () => {
    const { view } = await open(() =>
      systemView({
        ferrets: { known: true, readAt: '2026-12-22T18:41:52.000Z', fleetSlowed: false, rows: [] },
        memory: { freeBytes: null, totalBytes: null, problem: false },
        load: { perCpu: null, cpus: null, problem: false },
      }),
    );
    expect(text(view.container)).toContain('No ferret is running.');
    expect(view.container.querySelector('[data-tile="memory"]')?.textContent).toContain('Not known');
    expect(view.container.querySelector('[data-tile="load"]')?.textContent).toContain('Not known');
  });

  it('keeps the last page and says since when after a failed poll; a daemon too old says so', async () => {
    let fail = false;
    const { view } = await open(() => {
      if (fail) throw new DaemonCallError(500, 'boom', 'boom');
      return systemView();
    });
    fail = true;
    await pause(10_500);
    expect(view.container.querySelector('[data-system-stale]')?.textContent).toContain('Not updated since');
    expect(text(view.container)).toContain('All fine.');
    const old = await mount(
      <SystemPage
        client={refusingClient(404, 'not_found', 'no route')}
        connection={{ daemonId: 'd' }}
        onNavigate={() => undefined}
      />,
    );
    await pause(20);
    expect(text(old.container)).toContain('too old to show System');
  });

  it('asks again every ten seconds while shown', async () => {
    const { client } = await open(() => systemView());
    await pause(10_500);
    expect(client.calls.filter(call => call.route === ROUTE).length).toBeGreaterThanOrEqual(2);
  });

  it('starts the three sections closed, each with a line that already says the main thing, and a problem is said in words', async () => {
    const { view } = await open(() => strainedView(), []);
    const sections = [...view.container.querySelectorAll('[data-fold]')] as HTMLElement[];
    expect(sections.map(each => each.getAttribute('data-fold'))).toEqual(FOLDS);
    expect(sections.every(each => !each.hasAttribute('data-open'))).toBe(true);
    // Closed, nothing of the body is drawn.
    expect(
      view.container.querySelector('[data-system-ferrets], [data-system-waiting], [data-system-history]'),
    ).toBeNull();
    const line = (index: number): string => sections[index]?.querySelector('[data-fold-summary]')?.textContent ?? '';
    expect(line(0)).toContain('nora slowed; 5, most memory nora 11 GB');
    // Starts held is a problem now; a restart waiting and a process stopped earlier are not coloured.
    expect(line(1)).toContain('Starts held; 1 waits to restart, juno had a process stopped, Tue 22 Dec, 5:58 PM');
    expect(line(2)).toMatch(/^load \d+% to \d+%$/);
    expect(view.container.querySelectorAll('[data-fold-summary][data-tone="problem"]').length).toBe(2);
    // The headline and the four tiles are never inside a section.
    expect(view.container.querySelector('[data-system-headline]')?.closest('[data-fold]')).toBeNull();
    expect(view.container.querySelector('[data-system-tiles]')?.closest('[data-fold]')).toBeNull();
  });

  it('says nothing is waiting in the closed line, and when it is not all known', async () => {
    const quiet = await open(() => systemView(), []);
    expect(quiet.view.container.querySelector('[data-fold="system-waiting"] [data-fold-summary]')?.textContent).toBe(
      'nothing is waiting',
    );
    const unknown = await open(() => systemView({ hold: null, waiting: { restarts: [], stopped: null } }), []);
    const line = unknown.view.container.querySelector('[data-fold="system-waiting"] [data-fold-summary]');
    expect(line?.textContent).toBe('not all known');
    expect(line?.getAttribute('data-tone')).toBeNull();
  });

  it('says how many ferrets have no memory reading, and names a kind of waiting, never "waiting" for all', () => {
    const rows = (...gb: (number | null)[]) =>
      gb.map((value, index) => ({
        id: `f${String(index)}`,
        name: `ferret${String(index)}`,
        memoryBytes: value === null ? null : Math.round(value * 1024 ** 3),
        capBytes: 12 * 1024 ** 3,
        slowed: false,
      }));
    const known = (list: ReturnType<typeof rows>) =>
      systemView({ ferrets: { known: true, readAt: '2026-12-22T18:41:52.000Z', fleetSlowed: false, rows: list } });
    expect(ferretsLine(known(rows(4, null))).says).toBe('2, most memory ferret0 4.0 GB, 1 not known');
    expect(ferretsLine(known(rows(null, null))).says).toBe('2, memory not known');
    // The words take the time from the caller: a plain clock here, so no time zone is involved.
    const at = (iso: string) => iso.slice(11, 16);
    const slowOnly = systemView({ hold: { holdStarts: false, shedOptional: true, reason: 'delay' } });
    expect(waitingLine(slowOnly, at)).toEqual({ says: '', problem: 'Background work paused' });
    expect(waitingLine(strainedView(), at).problem).toBe('Starts held');
    expect(
      waitingLine(
        systemView({
          waiting: {
            restarts: [],
            stopped: [
              { id: 'a', name: 'a', at: '2026-12-22T17:58:00.000Z' },
              { id: 'b', name: 'b', at: '2026-12-22T17:40:00.000Z' },
            ],
          },
        }),
        at,
      ),
    ).toEqual({
      says: '2 processes stopped for too much memory, newest 17:58',
    });
  });

  it('says an old look, a list still loading and a list that could not be read, each in its own words', async () => {
    const old = await open(() =>
      systemView({ ferrets: { known: false, why: 'no-look', lastLookAt: '2026-12-22T17:12:00.000Z' } }),
    );
    expect(text(old.view.container)).toContain('The last look at memory was at 5:12 PM. That is too old to show.');
    const loading = await open(() => systemView({ ferrets: { known: false, why: 'loading' } }));
    expect(text(loading.view.container)).toContain('Ferretry does not have its full list of ferrets.');
    expect(ferretsUnknown('unavailable')).toBe('Not known: Ferretry could not read it.');
  });

  it('shows an unread ferret as "Not known" in its row and says so in the closed line and the headline', async () => {
    const view = systemView({
      headline: {
        kind: 'partly-unknown',
        tone: 'unknown',
        text: 'Nothing is wrong in what could be read. Not known: juno’s memory.',
      },
      ferrets: {
        known: true,
        readAt: '2026-12-22T18:41:52.000Z',
        fleetSlowed: false,
        rows: [
          { id: 'f1', name: 'nora', memoryBytes: 9 * 1024 ** 3, capBytes: 12 * 1024 ** 3, slowed: false },
          { id: 'f6', name: 'juno', memoryBytes: null, capBytes: 12 * 1024 ** 3, slowed: false },
        ],
      },
    });
    const closed = await open(() => view, []);
    expect(closed.view.container.querySelector('[data-fold="system-ferrets"] [data-fold-summary]')?.textContent).toBe(
      '2, most memory nora 9.0 GB, 1 not known',
    );
    const { view: page } = await open(() => view);
    expect(text(page.container)).not.toContain('All fine');
    expect(page.container.querySelector('[data-system-ferrets] tbody')?.textContent).toContain('Not known');
  });

  it('opens a section when its heading is pressed, and remembers it on this device', async () => {
    const first = await open(() => systemView(), []);
    const heading = first.view.container.querySelector('[data-fold="system-last-hour"] button') as HTMLElement;
    await interact(() => heading.click());
    expect(first.view.container.querySelector('[data-system-history]')).not.toBeNull();
    const again = await open(() => systemView(), []);
    expect(again.view.container.querySelector('[data-fold="system-last-hour"]')?.hasAttribute('data-open')).toBe(true);
    expect(again.view.container.querySelector('[data-fold="system-ferrets"]')?.hasAttribute('data-open')).toBe(false);
  });
});
