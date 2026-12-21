import { describe, it } from 'bun:test';
import should from 'should';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { InputAsksAdapter, inputTellSendId } from '../../../../daemon/adapters/inputs/asks.ts';
import type { AgendaId } from '../../../../daemon/lib/inputs/wire.ts';

describe('handing the owner a page Ferretry stopped asking codes for (W1-18)', () => {
  const none = { promptOf: async () => undefined };
  const LINE =
    'Ferretry stopped asking for codes for github.com after 3 rejected codes in 10 minutes. Take the page to finish signing in.';

  it('should put one notice about the ferret on the agenda, and only once per key', async () => {
    const asks = new StubAsksV2Store().view('vault');
    const adapter = new InputAsksAdapter(asks, none);

    await adapter.handOver('f1', 'request1:stopped', LINE);
    await adapter.handOver('f1', 'request1:stopped', LINE);
    const open = (await asks.find({ type: ['notice'], state: ['open'] })).rows;

    should(open).have.length(1);
    const full = await asks.show(open[0]?.id as never);
    should(full?.why).equal(LINE);
    should(full?.about).eql({ kind: 'ferret', ref: 'f1' });
    should(full?.raisedBy).equal('daemon');
  });

  it('should be total: an Asks that refuses, or has no notify, raises nothing and throws nothing', async () => {
    const asks = new StubAsksV2Store().view('vault');
    await new InputAsksAdapter(
      {
        ...asks,
        notify: async () => {
          throw new Error('the board is full');
        },
      },
      none,
    ).handOver('f1', 'k', LINE);
    const { notify: _notify, ...without } = asks;
    await new InputAsksAdapter(without, none).handOver('f1', 'k', LINE);
  });

  it('should send each follow-up tell under a send id apart from the card’s own', () => {
    const card = 'A3' as AgendaId;

    should(inputTellSendId('f1', card, 'stopped')).not.equal(inputTellSendId('f1', card));
    should(inputTellSendId('f1', card, 'rejected:A4')).not.equal(inputTellSendId('f1', card, 'rejected:A5'));
  });
});
