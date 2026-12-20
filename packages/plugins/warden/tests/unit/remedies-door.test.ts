import { describe, it } from 'bun:test';
import should from 'should';
import { PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { ok } from '@ferretry/std';
import { createWardenRemedies } from '../../daemon/remedies.ts';
import { wardenAsks } from '../support/asks.ts';

/** The one door of every act: while it refuses, nothing is sent, pressed, stopped or resumed, and no act is recorded. */
function subject(door: (ferret: string) => Promise<string | undefined>) {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), state: 'working' });
  const { asks } = wardenAsks();
  const conversation = fakeConversation();
  const sent: string[] = [];
  const pressed: string[] = [];
  (conversation as { send: unknown }).send = async (ferret: string, _by: unknown, message: { message: string }) => {
    sent.push(`${ferret}:${message.message}`);
    return ok({ disposition: 'delivered' });
  };
  (conversation as { interrupt: unknown }).interrupt = async (ferret: string) => {
    pressed.push(ferret);
    return ok({ pressed: true });
  };
  const acted: string[] = [];
  const made = createWardenRemedies({
    ferrets,
    asks,
    conversation,
    acted: (ferret, action, outcome) => acted.push(`${ferret} ${action} ${outcome}`),
    door,
  });
  return { ferrets, sent, pressed, acted, ...made };
}

const DOWN = 'the internet is down';
const closed = async (): Promise<string | undefined> => DOWN;

describe('the door of every Warden act, closed', () => {
  it('should send no nudge', async () => {
    const w = subject(closed);
    await should(w.remedies.nudge('f1', 'hello')).rejectedWith(/the internet is down/u);
    await should(w.remedies.nudgeReceipt?.('f1', 'hello')).rejectedWith(/the internet is down/u);
    should(w.sent).eql([]);
    should(w.acted).eql([]);
  });

  it('should press no Escape', async () => {
    const w = subject(closed);
    await should(w.remedies.interrupt('f1')).rejectedWith(/the internet is down/u);
    should(w.pressed).eql([]);
    should(w.acted).eql([]);
  });

  it('should stop, restart and resume nothing', async () => {
    const w = subject(closed);
    await should(w.remedies.stop('f1', 'why')).rejectedWith(/the internet is down/u);
    await should(w.remedies.restart('f1', undefined, PERSON_ORIGIN)).rejectedWith(/the internet is down/u);
    await should(w.remedies.resume('f1', undefined, PERSON_ORIGIN)).rejectedWith(/the internet is down/u);
    should(w.ferrets.stops).eql([]);
    should(w.acted).eql([]);
  });

  it('should decline a conditional stop without asking to confirm it', async () => {
    const w = subject(closed);
    let confirms = 0;
    const answer = await w.stopIf('f1', 'L1', 'why', async () => ++confirms > 0);
    should(answer).equal('declined');
    should(confirms).equal(0);
    should(w.ferrets.stops).eql([]);
  });

  it('should refuse the total resume the auto-revive makes, with the reason', async () => {
    const w = subject(closed);
    should(await w.resume('f1', undefined, PERSON_ORIGIN)).eql({ ok: false, reason: DOWN });
  });
});

describe('the door of every Warden act, open or unable to answer', () => {
  it('should let an act through when the door says nothing', async () => {
    const w = subject(async () => undefined);
    await w.remedies.nudge('f1', 'hello');
    should(w.sent).eql(['f1:hello']);
    should(w.acted).eql(['f1 nudge done']);
  });

  it('should let an act through when the door cannot answer (the machine acts as before)', async () => {
    const w = subject(async () => {
      throw new Error('the test could not run');
    });
    await w.remedies.nudge('f1', 'hello');
    should(w.sent).eql(['f1:hello']);
  });
});
