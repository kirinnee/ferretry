import { describe, expect, test } from 'bun:test';
import { busy, SCENES } from '../../support/daemon/busy-locked.ts';
import { CALLER, OTHER } from '../../support/daemon/speaker-rig.ts';

/**
 * THE OWNER'S STOP ENDS THE FERRET'S ACTIVE TURN AT ONCE (review round 2 of the page's work stop). With the lock `locked` the page never
 * stops the work for a bare stop word, so the DAEMON's send is the only stop: it must be a send-now, or a busy ferret keeps working
 * and the stop waits in the harness queue for the next turn boundary. The REAL `VoiceStream`, its send adapter (`conversationSend`),
 * and a ferret that stays busy behind Conversation's send contract (a plain send queues, a send-now interrupts): the assertion is on
 * the ferret's turn, not on a message being accepted. Another voice's "Stop" (the lock does not vouch for it) never interrupts it.
 */

describe.each(['Stop.', 'Wait.'])('the owner says %p while the ferret is busy: its turn ends AT ONCE', said => {
  test.each(SCENES)('%s', async (_name, scene) => {
    const b = await busy(said, CALLER);
    await scene(b);
    expect(b.ferret.state.active).toBe(false); // the active turn was interrupted, not left to run to the next boundary
    expect(b.ferret.state.interrupts).toBe(1); // once, never a second
    expect(b.ferret.state.queued).toEqual([]); // and nothing waited behind the work
  });
});

describe('another voice’s "Stop." never ends the ferret’s turn', () => {
  test.each(SCENES)('%s', async (_name, scene) => {
    const b = await busy('Stop.', OTHER);
    await scene(b);
    expect(b.ferret.state.active).toBe(true);
    expect(b.ferret.state.interrupts).toBe(0);
    // The page's plain cut note may wait in the queue; the instruction to stop and wait never goes.
    expect(b.ferret.state.queued.filter(each => each.includes('[interrupted:'))).toEqual([]);
    expect(b.ferret.state.delivered.filter(each => each.includes('[interrupted:'))).toEqual([]);
  });
});
