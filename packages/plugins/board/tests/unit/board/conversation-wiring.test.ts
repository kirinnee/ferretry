import { describe, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { KICK_WINDOW_MS } from '../../../daemon/lib/work/kick-gate.ts';
import { as, boot } from '../../integration/daemon/harness.ts';
import { triage } from '../work/fixtures.ts';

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
  test('a helper started with a brief under a triaged task of its lead gets its card, and the owner’s own start none', async () => {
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
    const stored = async () => (await world.store.many(['F1', 'F2'] as never)).map(task => task.ask.text);
    expect(await stored()).toEqual([]);

    const lead = await world.host.request('POST', '/v1/board/tasks', {
      body: {
        kind: 'feature',
        title: 'Green Badge',
        assignee: 'f1',
        ask: { text: 'Make it green', source: 'session:f1' },
      },
      headers: as('ferret:f1'),
    });
    const { id } = lead.json<{ task: { id: string } }>().task;
    await world.host.request('POST', `/v1/board/tasks/${id}/triage`, {
      body: { triage: triage({ size: 'tiny' }) },
      headers: as('ferret:f1'),
    });
    world.ferrets.add({ id: ferretId('h1'), parent: ferretId('f1') });
    await world.observe('ferret.started', {
      ...{ ferret: 'h1', name: 'h1', role: 'helper', folder: '/work', by: 'ferret', parent: 'f1' },
      brief: 'Make the badge green',
    });
    expect(await stored()).toEqual(['Make it green', 'Make the badge green']);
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
