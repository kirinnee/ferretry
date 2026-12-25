import { describe, it } from 'bun:test';
import should from 'should';
import { selectWardenAccount, type WardenSelectionInput } from '../../daemon/lib/index.ts';
import { lastLookOf } from '../../daemon/lib/sweep.ts';

const NOW = Date.parse('2026-12-25T12:00:00.000Z');

const input = (overrides: Partial<WardenSelectionInput> = {}): WardenSelectionInput => ({
  accounts: ['cheap', 'middle', 'dear'],
  installedAgents: ['cheap', 'middle', 'dear'],
  usage: [],
  state: {},
  nowMs: NOW,
  ...overrides,
});

const pick = (overrides: Partial<WardenSelectionInput> = {}) => {
  const selection = selectWardenAccount(input(overrides));
  if (selection.exhausted) throw new Error('every account was ineligible');
  return selection;
};

describe('a second look rotates: never the ferret\'s own login, never the same account or model twice in a row', () => {
  it('should leave the order and the policy alone when no rotation is asked for', () => {
    should(pick().account.agent).eql('cheap');
  });

  it('should skip the ferret\'s own login and take the next in the owner\'s list order (the cheap one first)', () => {
    const selection = pick({ rotation: { ownLogin: 'cheap' } });
    should(selection.account.agent).eql('middle');
    should(selection.reason).eql('rotation');
    should(selection.skipped.cheap).eql('the login of the ferret being looked at');
    should(selection.relaxed).be.undefined();
  });

  it('should not use the account of the last look twice in a row', () => {
    should(pick({ rotation: { last: { agent: 'cheap' } } }).account.agent).eql('middle');
  });

  it('should not use the model of the last look twice in a row, though it is another account', () => {
    const accounts = [
      { agent: 'a', model: 'm1' },
      { agent: 'b', model: 'm1' },
      { agent: 'c', model: 'm2' },
    ];
    const selection = pick({ accounts, installedAgents: ['a', 'b', 'c'], rotation: { last: { agent: 'a', model: 'm1' } } });
    should(selection.account.agent).eql('c');
    should(selection.skipped.b).eql('the account of the last look (never twice in a row)');
  });

  it('should keep both rules at once: not the own login and not the last one', () => {
    should(pick({ rotation: { ownLogin: 'cheap', last: { agent: 'middle' } } }).account.agent).eql('dear');
  });

  it('should still look, on the same model, when no other model is eligible, and say so', () => {
    const selection = pick({
      installedAgents: ['cheap', 'middle'],
      rotation: { ownLogin: 'cheap', last: { agent: 'middle' } },
    });
    should(selection.account.agent).eql('middle');
    should(selection.relaxed).eql(['no other model was eligible, so the look runs on the model of the last one']);
  });

  it('should still look, on the ferret\'s own login, when it is the only one eligible, and say so', () => {
    const selection = pick({ installedAgents: ['cheap'], rotation: { ownLogin: 'cheap' } });
    should(selection.account.agent).eql('cheap');
    should(selection.relaxed).eql(['no other login was eligible, so the look runs on the ferret\'s own login']);
  });

  it('should rotate by the cursor as before under round robin, with the own login left out', () => {
    const selection = pick({
      failover: { policy: 'round_robin' },
      state: { rrCursor: 0 },
      rotation: { ownLogin: 'middle' },
    });
    should(selection.account.agent).eql('dear');
  });

  it('should read the last look from the records the Warden keeps, the newest by its start', () => {
    should(lastLookOf({})).eql({});
    const records = [
      { id: 'w1', scope: 'session', origin: 'sweep', startedAt: '2026-12-25T08:00:00.000Z', reportPath: 'r', agent: 'cheap', model: 'm1' },
      { id: 'w2', scope: 'session', origin: 'sweep', startedAt: '2026-12-25T10:00:00.000Z', reportPath: 'r', agent: 'middle' },
      { id: 'w3', scope: 'session', origin: 'sweep', startedAt: '2026-12-25T09:00:00.000Z', reportPath: 'r', agent: 'dear', model: 'm9' },
    ];
    should(lastLookOf({ investigations: records } as never)).eql({ last: { agent: 'middle' } });
  });
});
