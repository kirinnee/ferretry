import { expect, test } from 'bun:test';
import { ferretsAdapter, factsOf } from '../../daemon/lib/rounds/adapters.ts';

const view = (over: Record<string, unknown>) =>
  ({
    id: 'F12',
    projectId: 'unfiled',
    assignee: null,
    owner: 'fy-lead',
    links: { prs: [] },
    work: {
      kind: 'make',
      stage: 'work',
      spec: { version: 1, bytes: 40, markdown: '## Limits\n\n- money: $25\n', approved: { via: 'owner', at: 'x' } },
      triage: { size: 'small', risk: { level: 'low', tags: [] } },
    },
    ...over,
  }) as never;

test('the owner’s approved amount counts only when it is the spec’s own amount, and an unreadable deadline is none', () => {
  expect(factsOf(view({ approvedMoneyUsd: 25 })).ownerMoneyApproved).toBe(true);
  expect(factsOf(view({ approvedMoneyUsd: 20 })).ownerMoneyApproved).toBe(false);
  const odd = view({ approvedMoneyUsd: 25 }) as { work: Record<string, unknown> };
  odd.work.deadline = 'not a time';
  expect(factsOf(odd as never).deadlineMs).toBeUndefined();
});

test('a start the money check refuses keeps its money refusal and says the refusal in words', async () => {
  const refusal = { kind: 'unknown' };
  const api = { start: async () => ({ ok: false, error: { reason: 'No new ferret may start.', money: refusal } }) };
  const adapter = ferretsAdapter(api as never, () => 0);
  const failed = await adapter.start({
    requestId: 'r',
    lead: 'fy-lead',
    folder: '/w',
    runtime: 'rt',
    title: 't',
    prompt: 'p',
  });
  expect(failed).toEqual({ ok: false, error: { kind: 'unknown', sentence: 'No new ferret may start.' } });
});
