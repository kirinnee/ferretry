/**
 * THE LOG TAB WITH WHAT THE TASKS DID (Work E16): the ended agendas and Board's task history (`GET /v1/board/history?topic=`, the one history read)
 * in one list, newest first, how they merge, the Earlier button that reads both, and a machine without a board.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { TopicPage } from '../../../../app/features/agenda/topic-page.tsx';
import { agendaLogEntry, topicLogLines } from '../../../../app/features/agenda/topic-log.tsx';
import { pacificMoment } from '../../../../app/lib/ask-time.ts';
import type { LogEntry } from '../../../../app/lib/places-log.ts';
import { taskEntry } from '../../../../app/lib/task-history.ts';
import { click, mountShell, spin } from '../../../support/app/agenda-mount.tsx';
import {
  closedServer,
  ended,
  endedAtOf,
  liveClosed,
  placeOf,
  summary,
  topicRead,
  topicWorld,
} from '../../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NOW = Date.parse('2026-12-20T12:00:00.000Z');

const draw = async (world: ReturnType<typeof topicWorld>) => {
  mounted = await mountShell(
    <TopicPage
      now={Date.parse('2026-12-20T12:00:00.000Z')}
      onBack={() => undefined}
      runtime={world.runtime}
      tab="log"
      topic="A1"
    />,
  );
  return mounted.container as HTMLElement;
};

const rows = (root: HTMLElement): string[] =>
  [...root.querySelectorAll('[data-log] li')].map(
    each => each.getAttribute('data-agenda') ?? `task:${each.getAttribute('data-task')}`,
  );

const moved = (task: string, at: string, text = 'moved to work') => ({ task, title: `Task ${task}`, at, text });

describe('the merge', () => {
  const agendas = [
    summary(2, { state: 'answered', at: '2026-12-18T09:00:00.000Z' }),
    summary(3, { state: 'dismissed', at: '2026-12-16T09:00:00.000Z' }),
  ];
  const history: LogEntry[] = [
    taskEntry(moved('F1', '2026-12-19T09:00:00.000Z'), 0),
    taskEntry(moved('F2', '2026-12-17T09:00:00.000Z'), 1),
  ];

  it('puts the agendas and the task history in ONE newest-first list', () => {
    expect(
      topicLogLines(agendas, false, history, false).map(each => each.key.split(':').slice(0, 2).join(':')),
    ).toEqual(['task:F1', 'agenda:A2', 'task:F2', 'agenda:A3']);
  });

  it('keeps an open agenda out, and keeps the order of two things at the same instant', () => {
    const same = '2026-12-19T09:00:00.000Z';
    const lines = topicLogLines(
      [summary(4), summary(5, { state: 'answered', at: same })],
      false,
      [taskEntry(moved('F9', same), 0)],
      false,
    );
    expect(lines.map(each => each.key.split(':')[1])).toEqual(['A5', 'F9']);
  });

  it('orders and stamps an ended agenda by when it CLOSED, not when it was raised', () => {
    // A2 raised at 9, answered at 11; F1 moved at 10: the closure is the newer event and shows 11.
    const closed = summary(2, {
      state: 'answered',
      at: '2026-12-19T09:00:00.000Z',
      closedAt: '2026-12-19T11:00:00.000Z',
    });
    const lines = topicLogLines([closed], false, [taskEntry(moved('F1', '2026-12-19T10:00:00.000Z'), 0)], false);
    expect(lines.map(each => each.key.split(':')[1])).toEqual(['A2', 'F1']);
    expect(lines[0]?.at).toBe('2026-12-19T11:00:00.000Z');
    expect(agendaLogEntry(closed).at).toBe('2026-12-19T11:00:00.000Z');
    // Several ended agendas order among themselves by closing time too (raised order is the opposite here).
    const earlier = summary(3, {
      state: 'dismissed',
      at: '2026-12-19T10:30:00.000Z',
      closedAt: '2026-12-19T10:45:00.000Z',
    });
    expect(topicLogLines([earlier, closed], false, [], false).map(each => each.key.split(':')[1])).toEqual([
      'A2',
      'A3',
    ]);
  });

  it('holds back what a source with more behind its page could still outrank', () => {
    // The history's first page ends at 12-17: an agenda older than that may be older than rows not read yet, so it waits for the next page.
    const lines = topicLogLines(agendas, false, history, true);
    expect(lines.map(each => each.key.split(':')[1])).toEqual(['F1', 'A2', 'F2']);
    expect(agendaLogEntry(agendas[0] as never)).toMatchObject({
      key: 'agenda:A2',
      detail: 'answered',
      title: 'Agenda 2',
    });
  });
});

describe('how an ended agenda reads', () => {
  it('names how it ended: an approved spec says approved, a refused one refused, never "dismissed"', () => {
    const closed = (reason: string | undefined, state = 'dismissed') =>
      agendaLogEntry(summary(2, { state, closeReason: reason, closedAt: '2026-12-19T11:00:00.000Z' })).detail;
    expect(closed('approved')).toBe('approved');
    expect(closed('refused')).toBe('refused');
    // The owner's Change or Not now on a spec: his answer stays (the agenda is answered) and the Log says what came of it.
    expect(closed('changes-asked', 'answered')).toBe('changes asked');
    expect(closed('not-now', 'answered')).toBe('not now');
    expect(closed('withdrawn')).toBe('withdrawn');
    expect(closed('superseded')).toBe('replaced');
    expect(closed('expired')).toBe('expired');
    expect(closed('source-gone')).toBe('no longer needed');
    expect(closed('dismissed')).toBe('dismissed');
    // The owner's own clear carries no reason, and an answer none either: the state speaks.
    expect(closed(undefined)).toBe('dismissed');
    expect(closed(undefined, 'answered')).toBe('answered');
    // A reason this build has no words for falls back to the state, never to a blank.
    expect(closed('something-new')).toBe('dismissed');
  });

  it('draws "approved" and the time it ENDED on the Log row of an approved spec’s agenda', async () => {
    const world = topicWorld();
    world.topic = topicRead({
      agendas: [
        summary(2, {
          state: 'dismissed',
          closeReason: 'approved',
          at: '2026-12-19T09:00:00.000Z',
          closedAt: '2026-12-19T11:00:00.000Z',
        }),
        summary(3, { state: 'dismissed', closeReason: 'refused', at: '2026-12-18T09:00:00.000Z' }),
      ],
    });
    const root = await draw(world);
    const row = root.querySelector('[data-agenda="A2"]')?.textContent ?? '';
    expect(row).toContain('approved · ');
    expect(row).not.toContain('dismissed');
    // The time shown is when it ENDED (11:00 UTC), not when it was raised (09:00 UTC).
    expect(row).toContain(pacificMoment('2026-12-19T11:00:00.000Z'));
    expect(row).not.toContain(pacificMoment('2026-12-19T09:00:00.000Z'));
    expect(root.querySelector('[data-agenda="A3"]')?.textContent).toContain('refused · ');
  });
});

describe('the closed agendas stay whole and in order while the live first page moves (Earlier)', () => {
  const ids = (root: HTMLElement) => rows(root).filter(each => each.startsWith('A'));
  const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, at) => `A${from - at}`);
  /** A daemon holding `held` closed agendas: its topic read, and its closed pages in the order Asks serves them. */
  const daemon = (held: number[]) => {
    const world = topicWorld();
    const state = { rows: held.map(n => ended(n)) };
    world.closedFn = closedServer(() => state.rows);
    const refresh = async (): Promise<void> => {
      world.topic = liveClosed(state.rows);
      await interact(() => world.changed());
      await spin();
    };
    world.topic = liveClosed(state.rows);
    return { world, state, refresh };
  };
  const reads = (world: ReturnType<typeof topicWorld>) => world.asked.filter(each => each.route === 'GET /v1/agendas');

  it('keeps every row through a burst of closures that shares no row with the first page it replaces', async () => {
    // The reviewer's first probe: first page A23..A4, Earlier loaded A3..A2; then twenty more close and A23..A4 are on no live page.
    const { world, state, refresh } = daemon(Array.from({ length: 22 }, (_, at) => at + 2));
    const root = await draw(world);
    expect(ids(root)).toEqual(range(23, 4));
    await click(root, { text: 'Earlier' });
    expect(ids(root)).toEqual(range(23, 2));
    for (let n = 24; n <= 44; n += 1) state.rows.push(ended(n));
    await refresh();
    expect(ids(root)).toEqual(range(44, 2));
    expect([...root.querySelectorAll('button')].some(each => each.textContent === 'Earlier')).toBe(false);
  });

  it('keeps every row through repeated refreshes, and the next Earlier still goes on from where it stopped', async () => {
    const { world, state, refresh } = daemon(Array.from({ length: 60 }, (_, at) => at + 2));
    const root = await draw(world);
    await click(root, { text: 'Earlier' });
    expect(ids(root)).toEqual(range(61, 22));
    for (let n = 62; n <= 64; n += 1) {
      state.rows.push(ended(n));
      await refresh();
      // Every refresh shows the first page, then everything Earlier had read: no row lost, none twice.
      expect(ids(root)).toEqual(range(n, 22));
    }
    await click(root, { text: 'Earlier' });
    expect(ids(root)).toEqual(range(64, 2));
    expect(reads(world).at(-1)?.init).toMatchObject({ query: { state: 'closed', limit: '20', before: placeOf(22) } });
  });

  it('puts an agenda that closed LATE, whatever its id, at the top and loses none behind it', async () => {
    // The reviewer's second probe: A2 is raised first and closes last. Before, the closed page is A22..A3 and Earlier shows A2.
    const { world, state, refresh } = daemon(Array.from({ length: 20 }, (_, at) => at + 3));
    const root = await draw(world);
    expect(ids(root)).toEqual(range(22, 3));
    state.rows.push(ended(2, { closedAt: endedAtOf(40) }));
    await refresh();
    expect(ids(root)).toEqual(['A2', ...range(22, 4)]);
    await click(root, { text: 'Earlier' });
    expect(ids(root)).toEqual(['A2', ...range(22, 3)]);
    // And once paged, a late closure of another low id lands on top and the loaded rows stay.
    state.rows.push(ended(1, { closedAt: endedAtOf(50) }));
    await refresh();
    expect(ids(root)).toEqual(['A1', 'A2', ...range(22, 3)]);
  });

  it('reads a long loaded interval again page by page (more than one page of fifty)', async () => {
    const { world, state, refresh } = daemon(Array.from({ length: 100 }, (_, at) => at + 2));
    const root = await draw(world);
    for (let press = 0; press < 4; press += 1) await click(root, { text: 'Earlier' });
    expect(ids(root)).toEqual(range(101, 2));
    state.rows.push(ended(102));
    await refresh();
    expect(ids(root)).toEqual(range(102, 2));
    // The interval was read again in pages of fifty: a first page that ends where the next goes on.
    expect(
      reads(world).filter(each => (each.init as { query?: { limit?: string } }).query?.limit === '50'),
    ).toHaveLength(2);
  });

  it('drops a row that was brought back (open again) and one that closed again later moves to its new place', async () => {
    const { world, state } = daemon(Array.from({ length: 30 }, (_, at) => at + 2));
    const root = await draw(world);
    await click(root, { text: 'Earlier' });
    expect(ids(root)).toEqual(range(31, 2).slice(0, 30));
    // A20 is brought back (open again, in the live read), A25 closes again later.
    state.rows = state.rows
      .filter(each => each.id !== 'A20')
      .map(each => (each.id === 'A25' ? ended(25, { closedAt: endedAtOf(90) }) : each));
    world.topic = liveClosed(state.rows, {
      agendas: [summary(20), ...liveClosed(state.rows).agendas],
    });
    await interact(() => world.changed());
    await spin();
    expect(ids(root)).toEqual(['A25', ...range(31, 2).filter(each => each !== 'A25' && each !== 'A20')]);
  });

  it('shows what is still unread when the first page now reaches as far down as Earlier had', async () => {
    const { world, state, refresh } = daemon(Array.from({ length: 45 }, (_, at) => at + 2));
    const root = await draw(world);
    await click(root, { text: 'Earlier' });
    expect(ids(root)).toEqual(range(46, 7));
    // Twenty of the newest are brought back: the first page is A26..A7 again and A6..A2 are still behind Earlier.
    state.rows = state.rows.filter(each => Number(each.id.slice(1)) < 27);
    await refresh();
    expect(ids(root)).toEqual(range(26, 7));
    await click(root, { text: 'Earlier' });
    expect(ids(root)).toEqual(range(26, 2));
  });

  it('has no Earlier once the daemon holds nothing below the first page, and nothing at all when it holds nothing', async () => {
    const { world, state, refresh } = daemon(Array.from({ length: 25 }, (_, at) => at + 2));
    const root = await draw(world);
    await click(root, { text: 'Earlier' });
    expect(ids(root)).toEqual(range(26, 2));
    // Everything below the first page is brought back: the interval is the first page alone and Earlier is gone.
    state.rows = state.rows.filter(each => Number(each.id.slice(1)) > 6);
    await refresh();
    expect(ids(root)).toEqual(range(26, 7));
    expect([...root.querySelectorAll('button')].some(each => each.textContent === 'Earlier')).toBe(false);
    state.rows = [];
    world.topic = liveClosed([]);
    await interact(() => world.changed());
    await spin();
    expect(ids(root)).toEqual([]);
  });

  it('takes up a change that arrives while a page is being read, once that read ends', async () => {
    const { world, state } = daemon(Array.from({ length: 45 }, (_, at) => at + 2));
    const root = await draw(world);
    let release: () => void = () => undefined;
    world.closedGate = new Promise<void>(resolve => {
      release = resolve;
    });
    // The press goes out and waits on the gate; the first page moves meanwhile; then the page comes back.
    await click(root, { text: 'Earlier' });
    state.rows.push(ended(47), ended(48));
    world.topic = liveClosed(state.rows);
    await interact(() => world.changed());
    await spin();
    world.closedGate = undefined;
    release();
    await spin();
    expect(ids(root)).toEqual(range(48, 7));
  });

  it('says so when the rows cannot be read again, keeps what it shows, and the next press tries again', async () => {
    const { world, state, refresh } = daemon(Array.from({ length: 45 }, (_, at) => at + 2));
    const root = await draw(world);
    await click(root, { text: 'Earlier' });
    const served = world.closedFn;
    world.closedFn = () => ({ status: 503 });
    state.rows.push(ended(47));
    await refresh();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The earlier agendas could not be read.');
    // A27 fell off the first page and is on no page read: the hole stays, and is said, until the re-read works.
    expect(ids(root)).toEqual([...range(47, 28), ...range(26, 7)]);
    world.closedFn = served;
    await click(root, { text: 'Earlier' });
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(ids(root)).toEqual(range(47, 2));
  });

  it('never reorders what is shown when agendas of different id widths ended at one instant (Earlier pages by the id NUMBER)', async () => {
    // The reviewer's probe: A2..A23 all closed at the same instant. Asks sends A23..A4 first; A3 and A2 must come after, never between.
    const sameInstant = endedAtOf(5);
    const { world } = daemon([]);
    const state = {
      rows: Array.from({ length: 22 }, (_, at) => ended(at + 2, { at: sameInstant, closedAt: sameInstant })),
    };
    world.closedFn = closedServer(() => state.rows);
    world.topic = liveClosed(state.rows);
    const root = await draw(world);
    expect(ids(root)).toEqual(range(23, 4));
    await click(root, { text: 'Earlier' });
    expect(ids(root)).toEqual(range(23, 2));
    // A refresh that moves nothing reads the interval again and still shows it in the same order.
    await interact(() => world.changed());
    await spin();
    expect(ids(root)).toEqual(range(23, 2));
  });

  it('shows how an agenda below the first page ended when only its outcome changed (the first page does not move)', async () => {
    // The reviewer's probe: A23..A4 on the first page, Earlier read A3..A2; A2 was answered, then its outcome "not now" was written.
    const { world, state, refresh } = daemon(Array.from({ length: 22 }, (_, at) => at + 2));
    const root = await draw(world);
    await click(root, { text: 'Earlier' });
    const row = () => root.querySelector('[data-log] [data-agenda="A2"]')?.textContent ?? '';
    expect(row()).toContain('answered');
    state.rows = state.rows.map(each => (each.id === 'A2' ? { ...each, closeReason: 'not-now' } : each));
    await refresh();
    expect(row()).toContain('not now');
    expect(row()).not.toContain('answered');
    expect(ids(root)).toEqual(range(23, 2));
  });

  it('drops an agenda below the first page that was brought back, though the first page does not move', async () => {
    const { world, state, refresh } = daemon(Array.from({ length: 22 }, (_, at) => at + 2));
    const root = await draw(world);
    await click(root, { text: 'Earlier' });
    state.rows = state.rows.filter(each => each.id !== 'A2');
    await refresh();
    expect(ids(root)).toEqual(range(23, 3));
  });

  it('has no Earlier and reads nothing when the daemon holds no more than the first page', async () => {
    const { world } = daemon([2, 3]);
    const root = await draw(world);
    expect(ids(root)).toEqual(['A3', 'A2']);
    expect([...root.querySelectorAll('button')].some(each => each.textContent === 'Earlier')).toBe(false);
    expect(reads(world)).toHaveLength(0);
  });
});

describe('the Log tab', () => {
  it('draws the task history of the topic with the ended agendas, newest first, and reads it narrowed to the topic', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { state: 'answered', at: '2026-12-18T09:00:00.000Z' })] });
    world.history[''] = {
      entries: [moved('F1', '2026-12-19T09:00:00.000Z', 'approved the spec'), moved('F2', '2026-12-17T09:00:00.000Z')],
      next: null,
    };
    const root = await draw(world);
    expect(rows(root)).toEqual(['task:F1', 'A2', 'task:F2']);
    expect(root.querySelector('[data-task="F1"]')?.textContent).toContain('approved the spec');
    expect(world.asked.find(each => each.route === 'GET /v1/board/history')?.init).toMatchObject({
      query: { topic: 'A1' },
    });
    // One read of the history, never a second.
    expect(world.asked.filter(each => each.route === 'GET /v1/board/history')).toHaveLength(1);
  });

  it('opens nothing for a task when no board screen is placed, and shows no alert for a machine with no board', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { state: 'answered' })] });
    const root = await draw(world);
    expect(rows(root)).toEqual(['A2']);
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('reads the next page of the history, and of the agendas, with one press of Earlier', async () => {
    const world = topicWorld();
    world.topic = topicRead({
      agendas: [summary(3, { state: 'answered', at: '2026-12-19T09:00:00.000Z' })],
      moreClosed: placeOf(3),
    });
    world.closed = { agendas: [summary(2, { state: 'dismissed', at: '2026-12-15T09:00:00.000Z' })] };
    world.history[''] = { entries: [moved('F1', '2026-12-19T12:00:00.000Z')], next: 'cursor-1' };
    world.history['cursor-1'] = { entries: [moved('F2', '2026-12-16T09:00:00.000Z')], next: null };
    const root = await draw(world);
    // A3 is older than the history page's last row, which has more behind it: it waits for that page.
    expect(rows(root)).toEqual(['task:F1']);
    await click(root, { text: 'Earlier' });
    expect(rows(root)).toEqual(['task:F1', 'A3', 'task:F2', 'A2']);
    expect([...root.querySelectorAll('button')].some(each => each.textContent === 'Earlier')).toBe(false);
    expect(
      world.asked.find(
        each =>
          each.route === 'GET /v1/board/history' &&
          (each.init as { query?: { before?: string } } | undefined)?.query?.before === 'cursor-1',
      ),
    ).toBeDefined();
  });

  it('keeps the continuation and the ordering when a later history page fails, says so, and Earlier tries it again', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(3, { state: 'answered', at: '2026-12-19T09:00:00.000Z' })] });
    world.history[''] = { entries: [moved('F1', '2026-12-19T12:00:00.000Z')], next: 'cursor-1' };
    world.history['cursor-1'] = { status: 503 };
    const root = await draw(world);
    await click(root, { text: 'Earlier' });
    expect(root.querySelector('[data-history-failed]')?.textContent).toBe(
      'The earlier task history could not be read.',
    );
    // The agenda is older than the history page's last row, which still has more behind it: it stays held back, and Earlier is still there.
    expect(rows(root)).toEqual(['task:F1']);
    expect([...root.querySelectorAll('button')].some(each => each.textContent === 'Earlier')).toBe(true);
    world.history['cursor-1'] = { entries: [moved('F2', '2026-12-16T09:00:00.000Z')], next: null };
    await click(root, { text: 'Earlier' });
    expect(root.querySelector('[data-history-failed]')).toBeNull();
    expect(rows(root)).toEqual(['task:F1', 'A3', 'task:F2']);
    expect([...root.querySelectorAll('button')].some(each => each.textContent === 'Earlier')).toBe(false);
  });

  it('opens the task of a history line on the board screen when a board is installed', async () => {
    const world = topicWorld();
    world.history[''] = { entries: [moved('F1', '2026-12-19T12:00:00.000Z')], next: null };
    mounted = await mountShell(
      <ScreenHrefProvider
        href={(_daemon, plugin, screen, params) =>
          plugin === 'board' && screen === 'card' ? `/board/card/${params?.id ?? ''}` : undefined
        }
      >
        <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} tab="log" topic="A1" />
      </ScreenHrefProvider>,
    );
    const root = mounted.container as HTMLElement;
    expect(root.querySelector('[data-task="F1"] a')?.getAttribute('href')).toBe('/board/card/F1');
  });

  it('says nothing has happened when neither source has anything', async () => {
    const root = await draw(topicWorld());
    expect(root.querySelector('[data-empty="log"]')?.textContent).toBe('Nothing has happened on this topic yet.');
  });

  it('shows task history alone when no agenda has ended', async () => {
    const world = topicWorld();
    world.history[''] = { entries: [moved('F1', '2026-12-19T12:00:00.000Z')], next: null };
    const root = await draw(world);
    expect(rows(root)).toEqual(['task:F1']);
    expect(root.querySelector('[data-empty="log"]')).toBeNull();
  });
});
