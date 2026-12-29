import { describe, it } from 'bun:test';
import should from 'should';
import { cutRights } from '../../../daemon/lib/cut-rights.ts';

/** The lead of the receiver is `lead`, its lead `top`; `helper` and `peer` do not lead it. */
const leads = async (sender: string): Promise<boolean> => sender === 'lead' || sender === 'top';
const OWNER = '';

describe('what a joined delivery may do to the busy ferret it goes to', () => {
  it('should judge a send of one message by its sender', async () => {
    should(await cutRights({ senderSessionId: 'lead' }, leads)).eql({ chord: true, stop: true });
    should(await cutRights({ senderSessionId: 'helper' }, leads)).eql({ chord: false, stop: false });
    should(await cutRights({}, leads)).eql({ chord: true, stop: true });
    should(await cutRights({ senderSessionId: OWNER }, leads)).eql({ chord: true, stop: true });
  });

  it('should let the owner’s words keep the chord when a helper’s letter rides with them', async () => {
    const turn = await cutRights({ parts: [{ senderReference: 'helper' }, { senderReference: OWNER }] }, leads);

    should(turn.chord).be.true();
  });

  it('should press the stop key of the owner’s Send now though a helper’s letter rides with it', async () => {
    const turn = await cutRights(
      { now: true, parts: [{ senderReference: 'helper' }, { senderReference: OWNER, interrupt: true }] },
      leads,
    );

    should(turn).eql({ chord: true, stop: true });
  });

  it('should press the stop key of a lead’s --now though a peer’s letter rides with it', async () => {
    const turn = await cutRights(
      { now: true, parts: [{ senderReference: 'peer' }, { senderReference: 'lead', interrupt: true }] },
      leads,
    );

    should(turn.stop).be.true();
  });

  it('should NOT press the stop key of a helper’s --now, though a lead’s plain letter rides with it', async () => {
    const turn = await cutRights(
      { now: true, parts: [{ senderReference: 'lead' }, { senderReference: 'helper', interrupt: true }] },
      leads,
    );

    should(turn.stop).be.false();
    // The lead's own letter may still go by the chord: the turn holds one who may cut.
    should(turn.chord).be.true();
  });

  it('should press the owner’s stop key though a helper asked for --now in the same turn', async () => {
    const turn = await cutRights(
      {
        now: true,
        parts: [
          { senderReference: 'helper', interrupt: true },
          { senderReference: OWNER, interrupt: true },
        ],
      },
      leads,
    );

    should(turn.stop).be.true();
  });

  it('should NOT press the stop key when only a helper and a peer asked', async () => {
    const turn = await cutRights(
      {
        now: true,
        parts: [
          { senderReference: 'helper', interrupt: true },
          { senderReference: 'peer', interrupt: true },
        ],
      },
      leads,
    );

    should(turn.stop).be.false();
  });

  it('should send a turn of a peer and a helper alone without the chord', async () => {
    const turn = await cutRights({ parts: [{ senderReference: 'peer' }, { senderReference: 'helper' }] }, leads);

    should(turn).eql({ chord: false, stop: false });
  });

  it('should keep the chord for a turn of ferrets when ONE of them leads the receiver', async () => {
    const turn = await cutRights({ parts: [{ senderReference: 'peer' }, { senderReference: 'top' }] }, leads);

    should(turn.chord).be.true();
  });

  it('should judge a turn nobody marked as asking by the turn as a whole', async () => {
    const turn = await cutRights(
      { now: true, parts: [{ senderReference: 'lead' }, { senderReference: 'peer' }] },
      leads,
    );

    should(turn.stop).be.true();
  });
});
