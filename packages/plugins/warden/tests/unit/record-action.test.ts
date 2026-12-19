import { describe, expect, test } from 'bun:test';
import { recordWardenAction } from '../../daemon/lib/record-action.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
import type { WardenAction } from '../../daemon/lib/protocol.ts';

const action: WardenAction = {
  at: '2026-12-08T12:00:00.000Z',
  sessionId: 's1',
  action: 'failover',
  outcome: 'held',
  by: 'warden',
  actor: 'auto',
  detail: 'An approval is unanswered.',
};

describe('durable Activity replay', () => {
  test('replaying a row cannot duplicate Activity or its daily tally', () => {
    const first = recordWardenAction({}, action);
    expect(recordWardenAction(first, action)).toBe(first);
    expect(first.actions).toEqual([action]);
    expect(first.daily?.[0]?.asked.auto).toBe(1);
  });

  test('two separate owner acts with identical visible fields are both recorded and counted', () => {
    const owner: WardenAction = { ...action, actor: 'owner', by: 'owner' };
    const first = recordWardenAction({}, owner);
    const second = recordWardenAction(first, owner);
    expect(second.actions).toHaveLength(2);
    expect(second.daily?.[0]?.asked.owner).toBe(2);
  });

  test('a distinct row is counted once with its original investigator and Jev context', () => {
    const original = { ...action, reportPath: 'reports/1', actor: undefined };
    const state: WardenRuntimeState = {
      investigations: [
        {
          id: 'look-1',
          scope: 'session',
          origin: 'owner',
          startedAt: action.at,
          reportPath: 'reports/1',
          wardenName: 'warden-sparrow',
          jev: { verdict: 'off' },
        },
      ],
    };
    const next = recordWardenAction(state, original);
    expect(next.actions?.[0]?.investigator).toBe('warden-sparrow');
    expect(next.actions?.[0]?.jev).toEqual({ verdict: 'off' });
    expect(next.actions?.[0]?.actor).toBe('llm');
  });
});
