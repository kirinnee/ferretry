import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { PAIR_ASK_NAME_MAX, PAIR_ASK_WHY_MAX } from '../../../../contract/index.ts';
import { PairAsks } from '../../../../daemon/lib/pair-asks/service.ts';

/**
 * THE WORDS A PAIRING ASK RAISES FOR THE OWNER, through the stand-in that checks every raise a daemon part makes (StubAsksV2): the
 * request is raised with the WORST input a ferret can give: the longest name, the longest reason, a ferret with no name of its own.
 */
describe('the request of a ferret’s ask for a device passes the checker with the worst input', () => {
  test('the longest name and reason, from a ferret known only by its id, raise one open request', async () => {
    const store = new StubAsksV2Store();
    const asks = new PairAsks({
      asks: () => store.view('access'),
      nowMs: () => 1_700_000_000_000,
      ids: () => 'ask1',
      warn: message => {
        throw new Error(message);
      },
    });
    const name = 'N'.repeat(PAIR_ASK_NAME_MAX);
    const why = 'W'.repeat(PAIR_ASK_WHY_MAX);

    const told = await asks.ask('F1', { name, rights: 'full', why });

    expect(told.phase).toBe('open');
    const [open] = await asks.list();
    expect(open?.name).toBe(name);
    expect(open?.why).toBe(why);
  });
});
