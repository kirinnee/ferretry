/**
 * THE LOG TAB WITH WHAT THE TASKS DID (Work E16): the ended agendas and Board's task history (`GET /v1/board/history?topic=`, the one history read)
 * in one list, newest first, how they merge, the Earlier button that reads both, and a machine without a board.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { TopicPage } from '../../../../app/features/agenda/topic-page.tsx';
import { agendaLogEntry, topicLogLines } from '../../../../app/features/agenda/topic-log.tsx';
import type { LogEntry } from '../../../../app/lib/places-log.ts';
import { taskEntry } from '../../../../app/lib/task-history.ts';
import { click, mountShell } from '../../../support/app/agenda-mount.tsx';
import { summary, topicRead, topicWorld } from '../../../support/app/topic-world.ts';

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
      moreClosed: 'A3' as never,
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
