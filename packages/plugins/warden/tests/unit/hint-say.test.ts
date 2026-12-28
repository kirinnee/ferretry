import { describe, it } from 'bun:test';
import should from 'should';
import type { WardenFleetSession } from '../../daemon/lib/index.ts';
import { ferretClearPane, hintSendId } from '../../daemon/dialog-clear.ts';
import { hintSay } from '../../daemon/hint-say.ts';

/** The hint after a decline: said to a living ferret only, and never started by it. */

const sessionOf = (id: string, status: string): WardenFleetSession =>
  ({ config: { id }, state: { status } }) as unknown as WardenFleetSession;

const stand = (fleet: () => Promise<readonly WardenFleetSession[]>) => {
  const sent: { id: string; caller: unknown; request: { message: string; sendId?: string } }[] = [];
  const conversation = {
    send: async (id: string, caller: unknown, request: { message: string; sendId?: string }) => {
      sent.push({ id, caller, request });
      return { ok: true, value: {} };
    },
  };
  const say = hintSay(conversation as never, fleet);
  const pane = ferretClearPane({} as never, undefined, say);
  const settle = async () => await new Promise(resolve => setTimeout(resolve, 5));
  return { sent, say, pane, settle };
};

describe('hintSay: a hint never starts a ferret', () => {
  it('should say it once, as the Warden, to a running ferret', async () => {
    const run = stand(async () => [sessionOf('f1', 'running')]);
    run.pane.nudge('f1', 'use fy rm', 'q1');
    await run.settle();
    should(run.sent).have.length(1);
    should(run.sent[0]?.id).equal('f1');
    should(run.sent[0]?.caller).eql({ kind: 'warden' });
    should(run.sent[0]?.request.message).equal('use fy rm');
    should(run.sent[0]?.request.sendId).match(/^warden-hint-f1-[0-9a-f]{32}$/u);
  });

  for (const status of ['stopped', 'completed', 'failed', 'stalled', 'kill_failed'])
    it(`should send nothing to a ferret that is ${status} (stopped by a person between the No and the hint, or ended)`, async () => {
      const run = stand(async () => [sessionOf('f1', status)]);
      run.pane.nudge('f1', 'use fy rm', 'q1');
      await run.settle();
      should(run.sent).eql([]);
    });

  it('should send nothing for a ferret that is not in the fleet, nor when the fleet cannot be read, and never reject', async () => {
    const absent = stand(async () => [sessionOf('other', 'running')]);
    absent.pane.nudge('f1', 'x', 'q1');
    const unreadable = stand(async () => Promise.reject(new Error('fleet unreadable')));
    unreadable.pane.nudge('f1', 'x', 'q1');
    await absent.settle();
    should(absent.sent).eql([]);
    should(unreadable.sent).eql([]);
  });
});

describe('hintSendId: one hint, one id of at most 128 characters', () => {
  it('should give the same key the same id and another key another', () => {
    should(hintSendId('f1', 'hint-a-1')).equal(hintSendId('f1', 'hint-a-1'));
    should(hintSendId('f1', 'hint-a-1')).not.equal(hintSendId('f1', 'hint-a-2'));
    should(hintSendId('f1', 'k')).not.equal(hintSendId('f2', 'k'));
  });

  it('should cut a long rule id and dialog id by a digest, never past 128 characters', () => {
    const long = `rule-${'r'.repeat(63)}-${'d'.repeat(200)}-1766700000000`;
    const id = hintSendId('my1wqpir-368eee94-ffff-eeee-dddd-ccccbbbbaaaa-0123456789abcdef', long);
    should(id.length).be.belowOrEqual(128);
    should(id).match(/^warden-hint-.+-[0-9a-f]{32}$/u);
  });

  it('should give a hint with no key an id of its own each time', () => {
    should(hintSendId('f1', undefined)).not.equal(hintSendId('f1', undefined));
  });
});
