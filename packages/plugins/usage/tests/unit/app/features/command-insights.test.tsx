import { describe, expect, it } from 'bun:test';
import { fetchCommandInsights } from '../../../../app/features/commands/command-insights-api.ts';
import { CommandInsightsView, type CommandMachine } from '../../../../app/features/commands/command-insights.tsx';
import { interact } from '@ferretry/app/testing';
import {
  type CommandRequest,
  CommandInsightsSection,
} from '../../../../app/features/commands/command-insights-section.tsx';
import type { CommandCost, CommandInsights } from '../../../../contract/index.ts';
import { fakeClient } from '../support/client.ts';
import { commandCost, commandRow } from '../support/command-cost.ts';
import { cell, withView } from '../support/with-view.tsx';

const insights = (cost: CommandCost, counted: number, notCounted: number): CommandInsights => ({
  v: 1,
  from: '2026-12-01',
  to: '2026-12-21',
  cost,
  sessions: { counted, notCounted },
});

describe('usage#0 Commands in Insights', () => {
  it('adds several machines, names one that did not answer, and counts the sessions it could not read', async () => {
    const machines: CommandMachine[] = [
      {
        id: 'd-mac',
        name: 'mac',
        read: { kind: 'ready', at: 0, insights: insights(commandCost([commandRow('test')]), 200, 12) },
      },
      {
        id: 'd-box',
        name: 'box',
        read: { kind: 'ready', at: 0, insights: insights(commandCost([commandRow('test')]), 212, 6) },
      },
      { id: 'd-old', name: 'old', read: { kind: 'refused', why: 'not allowed' } },
      { id: 'd-nas', name: 'nas', read: { kind: 'offline' } },
    ];
    await withView(<CommandInsightsView machines={machines} />, async page => {
      const text = page.container.textContent ?? '';
      expect(cell(page.container, 'test', 'cost')).toBe('~$6.00');
      expect(cell(page.container, 'test', 'runs')).toBe('20');
      expect(text).toContain('Based on 412 of 430 sessions');
      expect(text).toContain('old did not answer: not allowed. Its sessions are not included.');
      expect(text).toContain('nas is offline.');
    });
  });

  it('says loading, and says plainly when no machine answered', async () => {
    await withView(
      <CommandInsightsView machines={[{ id: 'd-mac', name: 'mac', read: { kind: 'loading' } }]} />,
      async page => {
        expect(page.container.textContent).toContain('Reading mac');
        expect(page.container.querySelector('[data-commands]')).toBeNull();
      },
    );
    await withView(
      <CommandInsightsView machines={[{ id: 'd-mac', name: 'mac', read: { kind: 'offline' } }]} />,
      async page => {
        expect(page.container.textContent).toContain('nothing to show');
      },
    );
  });
});

describe('usage#0 reading the period', () => {
  it('asks the route for the days and the zone, and refuses an answer of another shape', async () => {
    const answer = insights(commandCost([commandRow('git')]), 3, 0);
    const client = fakeClient({ 'GET /v1/usage/insights/commands': () => answer });
    const period = { from: '2026-12-01', to: '2026-12-21', timeZone: 'America/Los_Angeles' };
    expect(await fetchCommandInsights(client, period)).toEqual(answer);
    expect(client.calls[0]?.query).toEqual({ from: '2026-12-01', to: '2026-12-21', tz: 'America/Los_Angeles' });
    const odd = fakeClient({ 'GET /v1/usage/insights/commands': () => ({ v: 2 }) });
    expect(fetchCommandInsights(odd, period)).rejects.toThrow();
  });
});

describe('usage#0 Commands section of the Insights overview', () => {
  it('asks every machine for the first and last day of the period and shows the sum, naming a silent one', async () => {
    const asked: string[] = [];
    const request: CommandRequest = async (daemon, from, to) => {
      asked.push(`${daemon.daemonId} ${from}..${to}`);
      if (daemon.daemonId === 'd-old') throw new Error('timed out');
      return insights(commandCost([commandRow('test')]), 10, 0);
    };
    const machines = ['d-mac', 'd-box', 'd-old'].map(id => ({ connection: { daemonId: id }, name: id.slice(2) }));
    await withView(
      <CommandInsightsSection
        machines={machines}
        request={request}
        days={['2026-12-01', '2026-12-02', '2026-12-03']}
      />,
      async page => {
        await interact(async () => {
          await new Promise(resolve => setTimeout(resolve, 20));
        });
        expect(asked.sort()).toEqual([
          'd-box 2026-12-01..2026-12-03',
          'd-mac 2026-12-01..2026-12-03',
          'd-old 2026-12-01..2026-12-03',
        ]);
        expect(cell(page.container, 'test', 'cost')).toBe('~$6.00');
        expect(page.container.textContent).toContain('old did not answer: timed out.');
      },
    );
  });
});

describe('usage#0 Commands in Insights: nothing read yet, and two machines of one name', () => {
  it('says the sessions are not read yet, with no table, when none of them has been read', async () => {
    const none = insights(commandCost([]), 0, 14);
    await withView(
      <CommandInsightsView machines={[{ id: 'd-mac', name: 'mac', read: { kind: 'ready', at: 0, insights: none } }]} />,
      async page => {
        expect(page.container.textContent).toContain(
          'None of the 14 sessions in this period has been read for its commands yet. They are read in the background, newest first.',
        );
        expect(page.container.textContent).not.toContain('No command was run');
        expect(page.container.querySelector('[data-commands]')).toBeNull();
      },
    );
  });

  it('keeps two machines of one name apart: each is waited for, and each answer counts', async () => {
    const request: CommandRequest = async daemon =>
      insights(commandCost([commandRow('test')]), daemon.daemonId === 'd-b' ? 5 : 10, 0);
    const machines = ['d-a', 'd-b'].map(id => ({ connection: { daemonId: id }, name: 'studio' }));
    await withView(
      <CommandInsightsSection machines={machines} request={request} days={['2026-12-01', '2026-12-02']} />,
      async page => {
        await interact(async () => {
          await new Promise(resolve => setTimeout(resolve, 20));
        });
        expect(cell(page.container, 'test', 'runs')).toBe('20');
      },
    );
  });
});
