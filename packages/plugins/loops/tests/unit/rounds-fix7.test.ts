/**
 * E10 fix 7 (PR 3498 r7 opus): a need closed on THIS visit by one seat is still listed open to the other seats of that visit, and
 * the prompt tells each to address EACH need. Addressing it again is a no-op success; a need closed on an EARLIER visit stays refused.
 */
import { describe, expect, test } from 'bun:test';
import { RoundAuthority } from '../../daemon/lib/round-authority.ts';
import { RoundsService } from '../../daemon/lib/rounds-service.ts';
import { HEAD_A, HEAD_B, HEAD_C, facts } from '../support/rounds-facts.ts';
import { CONFIG, NEED, review, rig, toReviewing, type Rig } from '../support/rounds-rig.ts';

const say = async (
  r: Rig,
  reviewer: string,
  requestId: string,
  head: string,
  verdict: 'ready' | 'blocked',
  ids: string[],
) => {
  const svc = new RoundsService({
    nowMs: () => Date.now(),
    store: r.rounds,
    authority: new RoundAuthority({
      roleOf: r.rounds.roleOf.bind(r.rounds),
      parentOf: async () => 'fy-lead',
      issueOf: async () => undefined,
    }),
  });
  try {
    await svc.submitVerdict({ kind: 'ferret', ferret: reviewer }, requestId, 'F12', {
      verdict,
      sha: head,
      addresses: ids.map(finding => ({ finding, outcome: 'resolved' as const })),
    });
    return { status: 200, message: '' };
  } catch (error) {
    const e = error as { status: number; message: string };
    return { status: e.status, message: e.message };
  }
};

describe('r7 opus: two seats on one visit both address the need they were told to address', () => {
  const twoSeats = async () => {
    const r = await rig({ ...CONFIG, runtimes: { builder: 'claude-build', reviewers: ['codex-a', 'glm-b'] } }, f => {
      f.task = facts({ size: 'medium' });
    });
    const first = await toReviewing(r, HEAD_A);
    await r.ticks(1); // starts the second seat
    const second = r.fakes.ferretOf(1, 'reviewer-1');
    await review(r, first, 1, HEAD_A, 'blocked', [{ ...NEED, file: 'src/a.ts', line: 10 }]); // fnd-1
    await review(r, second, 1, HEAD_A, 'blocked');
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1); // visit 2: both woken with fnd-1 open
    return { r, first, second };
  };

  test('the second seat gets 200, the closure row stays the first seat’s, and the verdict is recorded', async () => {
    const { r, first, second } = await twoSeats();
    expect(await say(r, first, 'r7-a', HEAD_B, 'ready', ['fnd-1'])).toEqual({ status: 200, message: '' });
    expect(await say(r, second, 'r7-b', HEAD_B, 'ready', ['fnd-1'])).toEqual({ status: 200, message: '' });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1']));
    expect(await r.rounds.closedNeeds('F12', { round: 1, visit: 2 })).toEqual(new Set(['fnd-1']));
    expect(await r.rounds.closedNeeds('F12', { round: 1, visit: 1 })).toEqual(new Set());
    expect((await r.rounds.verdictOf('F12', 1, second, HEAD_B))?.verdict).toBe('ready');
  });

  test('a blocked word on the same visit is recorded too, though its address is a no-op', async () => {
    const { r, first, second } = await twoSeats();
    expect(await say(r, first, 'r7-c', HEAD_B, 'ready', ['fnd-1'])).toEqual({ status: 200, message: '' });
    expect(await say(r, second, 'r7-d', HEAD_B, 'blocked', ['fnd-1'])).toEqual({ status: 200, message: '' });
    expect((await r.rounds.verdictOf('F12', 1, second, HEAD_B))?.verdict).toBe('blocked');
  });

  test('a need closed on an EARLIER visit is still refused on a later one', async () => {
    const { r, first, second } = await twoSeats();
    expect(await say(r, first, 'r7-e', HEAD_B, 'ready', ['fnd-1'])).toEqual({ status: 200, message: '' });
    r.fakes.head = { ok: true, value: HEAD_C };
    await r.ticks(1); // visit 3
    expect(await say(r, second, 'r7-f', HEAD_C, 'ready', ['fnd-1'])).toEqual({
      status: 422,
      message: 'fnd-1 is already closed; open needs: none',
    });
  });
});

describe('dominik: --blocked over small notes alone is refused (send --ready)', () => {
  const SMALL = { ...NEED, severity: 'low' };

  test('a visit with only small notes cannot be blocked; with a need, or no finding at all, blocked stands', async () => {
    const r = await rig(CONFIG, f => {
      f.task = facts({ size: 'medium' });
    });
    const reviewer = await toReviewing(r, HEAD_A);
    const refused = await say(r, reviewer, 'sn-1', HEAD_A, 'blocked', []);
    expect(refused.status).toBe(200); // no finding at all: unchanged
    const r2 = await rig(CONFIG, f => {
      f.task = facts({ size: 'medium' });
    });
    const rev2 = await toReviewing(r2, HEAD_A);
    const wrote = await r2.rounds.submitFindings(
      { caller: rev2, requestId: 'sn-f' },
      { task: 'F12', round: 1, sha: HEAD_A, findings: [SMALL] as never },
    );
    expect(wrote.ok).toBe(true);
    const only = await say(r2, rev2, 'sn-2', HEAD_A, 'blocked', []);
    expect(only.status).toBe(422);
    expect(only.message).toContain('send --ready');
    expect((await say(r2, rev2, 'sn-3', HEAD_A, 'ready', [])).status).toBe(200);
    const r3 = await rig(CONFIG, f => {
      f.task = facts({ size: 'medium' });
    });
    const rev3 = await toReviewing(r3, HEAD_A);
    await r3.rounds.submitFindings(
      { caller: rev3, requestId: 'sn-g' },
      { task: 'F12', round: 1, sha: HEAD_A, findings: [SMALL, { ...NEED, file: 'src/a.ts', line: 3 }] as never },
    );
    expect((await say(r3, rev3, 'sn-4', HEAD_A, 'blocked', [])).status).toBe(200);
  });
});
