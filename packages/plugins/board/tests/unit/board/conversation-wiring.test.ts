import { describe, expect, test } from 'bun:test';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { KICK_WINDOW_MS } from '../../../daemon/lib/work/kick-gate.ts';
import { as, boot } from '../../integration/daemon/harness.ts';

/**
 * Board -> Conversation (optional `uses`, lead decision D2 #12): with Conversation on, what Board owes a ferret is typed
 * through Conversation's ordinary send as the owner's; with it off, it is held with a warning and nothing fails.
 * Ferrets' `ferret.started` makes a started ferret's task (today's `SessionCards.open`).
 */

describe('D2 #12 Board talks to ferrets through Conversation', () => {
  test('turn.ended runs the turn-end checks and never rejects, with Conversation on or off', async () => {
    const on = await boot({ uses: { conversation: fakeConversation() } });
    const off = await boot();
    const payload = { ferret: 'f1', turn: 't1', outcome: 'completed', endedAt: '2026-11-07T09:00:00.000Z' };

    await on.observe('turn.ended', payload);
    await off.observe('turn.ended', payload);
  });
});

describe('a ferret that started, changed or STOPPED wakes the planner soon (a freed slot), one run for a burst', () => {
  const kicks = async (hook: string, payload: unknown, times = 1): Promise<number> => {
    const world = await boot();
    const job = world.jobs.get('board-work-plan') as { run: (signal: AbortSignal) => Promise<void> };
    let ran = 0;
    const real = job.run;
    job.run = async signal => {
      ran += 1;
      await real(signal);
    };
    for (let each = 0; each < times; each += 1) await world.observe(hook, payload);
    await world.host.settle();
    // gathered, not run back to back: the run comes when the window closes
    expect(ran).toBe(0);
    await world.host.clock.advance(KICK_WINDOW_MS);
    await world.host.settle();
    return ran;
  };

  test('ferret.changed with change: stopped kicks the plan job, as a start does', async () => {
    expect(await kicks('ferret.changed', { ferret: 'f1', state: 'stopped', change: 'stopped' })).toBe(1);
    expect(
      await kicks('ferret.started', { ferret: 'f1', name: 'f1', role: 'lead', folder: '/work', by: 'owner' }),
    ).toBe(1);
  });

  test('a burst of them is ONE run, never one each back to back', async () => {
    expect(await kicks('ferret.changed', { ferret: 'f1', state: 'stopped', change: 'stopped' }, 5)).toBe(1);
  });
});

describe('ferret.started makes the started ferret’s card (today’s SessionCards)', () => {
  test('a ferret started with a brief on a board that is on gets its card: the brief its ask, the ferret its holder', async () => {
    const world = await boot();
    await world.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, headers: as('owner') });

    await world.observe('ferret.started', {
      ferret: 'f1',
      name: 'f1',
      role: 'lead',
      folder: '/work',
      by: 'owner',
      brief: 'Make the badge green',
    });

    const board = await world.host.request('GET', '/v1/board', { headers: as('owner') });
    const tasks = board.json<{ tasks: { title: string; ask?: { text: string } | null }[] }>().tasks;
    expect(tasks.some(task => task.ask?.text === 'Make the badge green')).toBe(true);
  });

  test('a start the board made itself, or a daemon worker, gets no second card', async () => {
    const world = await boot();
    await world.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, headers: as('owner') });
    const base = { ferret: 'f1', name: 'f1', role: 'lead', folder: '/work', brief: 'Make the badge green' };

    await world.observe('ferret.started', { ...base, by: 'board' });
    await world.observe('ferret.started', { ...base, by: 'owner', label: 'ferretry-learning' });

    const board = await world.host.request('GET', '/v1/board', { headers: as('owner') });
    expect(board.json<{ tasks: unknown[] }>().tasks).toHaveLength(0);
  });
});
