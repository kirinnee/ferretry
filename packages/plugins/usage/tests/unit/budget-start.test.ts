import { expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { Instant } from '@ferretry/std';
import { type FerretBudgetsView, PAUSES_STATE } from '../../contract/index.ts';
import { usageAt } from '../support/usage-host.ts';

const RESETS = Date.parse('2027-01-01T00:00:00.000Z');
const PAUSE = { period: 'weekly', level: 'over_hard', limitUsd: 60, resetsAtMs: RESETS, timeZone: 'UTC' };

test('a start on a paused login is refused with the reset; one that names no login is asked about again later', async () => {
  const { host, hooks } = await usageAt({ config: { 'usage.yaml': { budgets: { work: { daily: { hard: 5 } } } } } });
  const decide = (login?: string) => hooks['start.decide']?.({ ...(login === undefined ? {} : { login }) });
  try {
    expect(decide('work')).toEqual({ allow: true });
    host.state('usage').plant(PAUSES_STATE, JSON.stringify({ format: 1, pauses: { work: PAUSE } }));
    await host.runJob('usage-restore');
    expect(decide('work')).toEqual({
      allow: false,
      reason:
        'login "work" is paused: over its weekly budget on this machine (its $60.00 hard limit) until Fri 00:00 (UTC)',
    });
    expect(decide('home')).toEqual({ allow: true });
    expect(decide()).toEqual({ allow: true });
  } finally {
    await host.stop();
  }
});

test('a damaged record of pauses refuses a budgeted login until it is measured, and no other', async () => {
  const { host, hooks } = await usageAt({ config: { 'usage.yaml': { budgets: { work: { daily: { hard: 5 } } } } } });
  const decide = (login: string) => hooks['start.decide']?.({ login });
  try {
    host.state('usage').plant(PAUSES_STATE, '{ damaged');
    await host.runJob('usage-restore');
    expect(decide('work')).toMatchObject({
      allow: false,
      reason: expect.stringContaining('the record of pauses is damaged'),
    });
    expect(decide('home')).toEqual({ allow: true });
  } finally {
    await host.stop();
  }
});

test('a ferret is told whether its own lineage’s logins are paused, and no amount', async () => {
  const budgets = { work: { daily: { hard: 5 } }, home: { daily: { hard: 5 } } };
  const { host, ferrets } = await usageAt({ config: { 'usage.yaml': { budgets } } });
  try {
    ferrets.add({ id: ferretId('lead'), login: 'home' as never, stateAt: '2026-12-16T09:00:00.000Z' as Instant });
    ferrets.add({ id: ferretId('stranger'), login: 'work' as never });
    await host.runJob('usage-budget');
    const answer = await host.request('GET', '/v1/usage/budgets', { as: { kind: 'ferret', id: 'lead' } });
    expect(answer.json<FerretBudgetsView>()).toEqual({ budgets: [{ login: 'home' as never, paused: false }] });
  } finally {
    await host.stop();
  }
});
