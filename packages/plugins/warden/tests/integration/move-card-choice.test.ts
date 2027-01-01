import { describe, expect, test } from 'bun:test';
import { asksRig } from '../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { LEAVE_HERE, type MoveProposal, proposalWords } from '../../daemon/lib/move-proposal.ts';

const START = Date.parse('2026-11-01T12:00:00.000Z');
const proposal: MoveProposal = {
  sessionId: 'f1',
  from: 'claude-a-wrapper',
  to: 'claude-b-wrapper',
  trigger: 'rate_limited',
  episode: 'h1-soft',
};
const logins = [
  { wrapper: 'claude-b-wrapper', room: '90% left', best: true as const, mostRoom: true as const },
  { wrapper: 'claude-c-wrapper', room: '60% left', mark: 'taken out of automatic moves' },
];

async function card(others = 0) {
  const rig = await asksRig({ now: () => new Date(START).toISOString() });
  const api = rig.service().view('warden');
  const owner = rig.service().view('agenda');
  const agenda = new AsksWardenAgenda(api, new NoticeEntries());
  await agenda.proposeMove(
    proposal,
    proposalWords(
      proposal,
      'Willow',
      'claude-a-wrapper hit its usage limit',
      undefined,
      others,
      undefined,
      { code: 'off' },
      logins,
    ),
  );
  const row = (await api.find({ state: ['open'] })).rows[0];
  if (row === undefined) throw new Error('the card was not raised');
  return { rig, api, owner, agenda, id: row.id };
}

describe('the move question is a choice card with the logins in it', () => {
  test('stands as ONE open question that lists every login, the best first, and "Leave it here"', async () => {
    const w = await card();
    try {
      const shown = await w.api.show(w.id);
      expect(shown?.type).toBe('choice');
      expect(shown?.title.startsWith('Where should ')).toBe(true);
      const options = (shown as { options?: { label: string; description?: string }[] } | undefined)?.options ?? [];
      expect(options.map(option => option.label)).toEqual(['claude-b-wrapper', 'claude-c-wrapper', LEAVE_HERE]);
      // The mark of a login taken out of automatic moves is said once, in the card's text, and not on each login
      expect(options[1]?.description).not.toContain('taken out of automatic moves');
      expect((shown as { context?: string } | undefined)?.context ?? '').toContain('taken out of automatic moves');
      const seen = await w.agenda.moveApprovals('f1', 'claude-a-wrapper', 0);
      expect(seen.open).toBe(1);
      expect(seen.rejected).toBe(false);
    } finally {
      await w.rig.dispose();
    }
  });

  test('picking a login is a Yes that names THAT login, also a login that was taken out', async () => {
    const w = await card();
    try {
      await w.owner.answer(w.id, { effect: 'choose', choice: 'claude-c-wrapper' }, { requestId: 'pick', by: 'host' });
      const seen = await w.agenda.moveApprovals('f1', 'claude-a-wrapper', 0, w.id);
      expect(seen.answeredYes?.chose).toBe('claude-c-wrapper');
      expect(seen.rejected).toBe(false);
    } finally {
      await w.rig.dispose();
    }
  });

  test('"Leave it here" is a No, and moves nothing', async () => {
    const w = await card();
    try {
      await w.owner.answer(w.id, { effect: 'choose', choice: LEAVE_HERE }, { requestId: 'stay', by: 'host' });
      const seen = await w.agenda.moveApprovals('f1', 'claude-a-wrapper', 0);
      expect(seen.rejected).toBe(true);
      expect(seen.answeredYes).toBeUndefined();
    } finally {
      await w.rig.dispose();
    }
  });
});

describe('the move card over the real Asks', () => {
  const many = Array.from({ length: 14 }, (_, at) => ({
    wrapper: `claude-${String(at)}-wrapper`,
    room: '50% left',
    ...(at === 0 ? { best: true as const } : {}),
  }));

  test('14 logins and 3 other ferrets are ONE open card, not a refusal', async () => {
    const rig = await asksRig({ now: () => new Date(START).toISOString() });
    try {
      const api = rig.service().view('warden');
      const agenda = new AsksWardenAgenda(api, new NoticeEntries());
      await agenda.proposeMove(
        proposal,
        proposalWords(
          proposal,
          'Willow',
          'claude-a-wrapper hit its usage limit',
          undefined,
          3,
          undefined,
          { code: 'off' },
          many,
        ),
      );
      expect((await api.find({ state: ['open'] })).rows).toHaveLength(1);
    } finally {
      await rig.dispose();
    }
  });

  test('a pick "and the other ferrets" names the LOGIN it goes to', async () => {
    const w = await card(2);
    try {
      await w.owner.answer(
        w.id,
        { effect: 'choose', choice: 'claude-b-wrapper and the other 2 ferrets' },
        { requestId: 'pick-all', by: 'host' },
      );
      const seen = await w.agenda.moveApprovals('f1', 'claude-a-wrapper', 0, w.id);
      expect(seen.answeredYes?.chose).toBe('claude-b-wrapper');
    } finally {
      await w.rig.dispose();
    }
  });
});
