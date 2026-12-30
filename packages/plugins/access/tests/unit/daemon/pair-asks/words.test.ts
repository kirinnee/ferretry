import { describe, expect, test } from 'bun:test';
import { RequestRaiseSchema } from '@ferretry/core-asks/contract/v2';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { PAIR_ASK_NAME_MAX, PAIR_ASK_WHY_MAX } from '../../../../contract/index.ts';
import { PairAsks } from '../../../../daemon/lib/pair-asks/service.ts';

/**
 * THE WORDS A PAIRING ASK RAISES FOR THE OWNER, held to the rules of a notice and to Asks' own schema (`checkNoticeWords`): the request is
 * raised with the WORST input a ferret can give (the longest name, the longest reason, a ferret known only by its id).
 */
describe('the request of a ferret’s ask for a device passes the checker with the worst input', () => {
  test('the longest name and reason, from a ferret known only by its id, raise one request whose words pass', async () => {
    const raised: (typeof RequestRaiseSchema)['_output'][] = [];
    const asks = new PairAsks({
      asks: () =>
        ({
          raiseRequest: async (input: unknown) => {
            const request = RequestRaiseSchema.parse(input);
            checkNoticeWords({ title: request.title, why: request.premise, context: request.context });
            raised.push(request);
            return { id: 'A1' };
          },
        }) as never,
      nowMs: () => 1_700_000_000_000,
      ids: () => 'ask1',
      warn: message => {
        throw new Error(message);
      },
    });
    const name = 'N'.repeat(PAIR_ASK_NAME_MAX);
    const why = 'W'.repeat(PAIR_ASK_WHY_MAX);

    const told = await asks.ask('mxko2u9z-c3d4b16d', { name, rights: 'full', why });

    expect(told.phase).toBe('open');
    expect(raised).toHaveLength(1);
    // None of the ferret's words is in what the owner's window is told.
    expect(JSON.stringify(raised)).not.toContain(name);
    expect(JSON.stringify(raised)).not.toContain(why);
  });
});
