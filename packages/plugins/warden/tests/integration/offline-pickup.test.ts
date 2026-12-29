import { describe, it } from 'bun:test';
import should from 'should';
import { type FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { WARDEN_OUTAGES, WARDEN_STATE } from '../../contract/index.ts';
import { REFLEX_NUDGE_MESSAGE } from '../../daemon/lib/index.ts';
import { endTurns, STUCK, world } from './offline-world.ts';

/** Feature 190 through the real subsystem, over fakes (the world is `offline-world.ts`): the pick-up after a ten-minute cut. */

describe('the fleet-wide pick-up after a ten-minute cut', () => {
  it('should pick up eight cut turns exactly once on the real ladder, leads first, and leave no row behind', async () => {
    const w = world({ extra: true });
    await w.pass(30);
    w.cut();
    await w.pass(30);
    endTurns(w, [...STUCK, 'person', 'held', 'waiting', 'question', 'owner-held', 'unreadable', 'long-work']);
    w.ferrets.setPrompt(ferretId('ended'), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add('ended');
    // The child sorts before its lead by id: only the common wave planner may put the lead first.
    const f1 = await w.ferrets.get(ferretId('f1'));
    w.ferrets.add({ ...f1, id: ferretId('f1'), parent: ferretId('f8') });
    w.held.add('held');
    w.ownerHeld.add('owner-held');
    w.unreadable.add('unreadable');
    w.conversation.askQuestion(ferretId('question'), 'q1');
    const waiting = await w.ferrets.get(ferretId('waiting'));
    w.ferrets.add({
      ...waiting,
      id: ferretId('waiting'),
      waiting: { since: w.kernel.clock.now(), condition: 'owner decision' },
    });
    const longWork = await w.ferrets.get(ferretId('long-work'));
    w.ferrets.add({
      ...longWork,
      id: ferretId('long-work'),
      working: { since: w.kernel.clock.now(), until: '2026-12-20T23:00:00.000Z' as never },
    });
    await w.pass(9 * 60 + 30);
    for (const id of STUCK) should(await w.typedTo(id)).eql([]);
    should(w.pressed).eql([]);
    w.restore();
    await w.pass(30);
    should(w.sent.length).be.lessThanOrEqual(3);
    // A pick-up is settled: it leaves no recovery row behind to weaken the ordinary ladder.
    should((await w.state()).recoveryNotes ?? {}).eql({});
    await w.pass(120);
    should(w.sent).have.length(8);
    should(w.sent.indexOf('f8')).be.lessThan(w.sent.indexOf('f1'));
    for (const id of STUCK) should(await w.typedTo(id)).eql(['continue']);
    for (const id of [
      'person',
      'ended',
      'busy',
      'held',
      'waiting',
      'question',
      'owner-held',
      'unreadable',
      'long-work',
    ])
      should(await w.typedTo(id)).eql([]);
    await w.pass(12 * 60);
    for (const id of STUCK) should(await w.typedTo(id)).eql(['continue']);
    w.disarm();
  });

  it('should send nothing when the owner has nudging off', async () => {
    const w = world({ config: { enabled: true, mayActAlone: { nudge: false } } });
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    await w.pass(10 * 60);
    w.restore();
    await w.pass(12 * 60);
    should(w.sent).eql([]);
    should((await w.outages())[0]?.until).be.a.Number();
    w.disarm();
  });

  it('should leave the ordinary silence floor for a working turn that never ended', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    w.ferrets.setPrompt(ferretId('f1'), { turnState: 'working', turnStateAt: String(w.kernel.clock.now()) });
    await w.pass(10 * 60);
    w.restore();
    await w.pass(9 * 60);
    should(await w.typedTo('f1')).eql([REFLEX_NUDGE_MESSAGE]);
    w.disarm();
  });

  it('should bound an unreadable ferret and still release the other cut ferrets', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2']);
    w.stalled.add('f1');
    await w.pass(10 * 60);
    w.restore();
    // Let the read bound fire without jumping over the following healthy read's own deadline.
    await w.pass(180, 5_000);
    should(await w.typedTo('f1')).eql([]);
    should(await w.typedTo('f2')).eql(['continue']);
    w.disarm();
  });

  it('r3 E: a ferret picked up after the cut and frozen again in its NEXT working turn is still nudged by the ordinary ladder', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    w.restore();
    await w.pass(60);
    should(await w.typedTo('f1')).eql(['continue']);
    // Its next turn: working again on the same launch, then silent behind a frozen screen.
    w.ferrets.setState(ferretId('f1'), 'working');
    w.ferrets.setPrompt(ferretId('f1'), { turnState: 'working', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.delete('f1');
    w.modelWrote('f1', new Date(w.kernel.clock.nowMs()).toISOString());
    await w.pass(12 * 60);
    w.disarm();
    should(await w.typedTo('f1')).eql(['continue', REFLEX_NUDGE_MESSAGE]);
  });

  it('r3: a restarted daemon sends no pick-up and no second continue', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, STUCK);
    w.restore();
    await w.pass(30);
    const first = [...w.sent];
    should(first.length).be.within(1, 3);
    w.restart();
    await w.pass(15 * 60);
    w.disarm();
    // Nobody got a second continue, and the ferrets not yet reached get no automatic one: the pick-up ended with the process.
    should(w.sent).eql(first);
  });

  it('r3: a cut closed while the daemon is down is no pick-up either', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    await w.pass(180);
    w.restart();
    await w.pass(120);
    w.restore();
    await w.pass(90);
    w.disarm();
    should(await w.typedTo('f1')).eql([]);
  });

  it('should stop a wave when the shared verdict turns offline after the first send', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3']);
    const send = w.conversation.send;
    w.conversation.send = async (...args) => {
      const answer = await send(...args);
      if (args[2].message === 'continue') {
        w.cut();
        await w.clock.advance(30_000);
      }
      return answer;
    };
    w.restore();
    await w.pass(30);
    w.disarm();
    should(w.sent).have.length(1);
  });

  it('should inherit ordinary nudge fail-open semantics for unclear connectivity after a proved close', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3', 'f4']);
    w.restore();
    await w.pass(30);
    should(w.sent).have.length(3);
    // A reset proves nothing: the fourth goes as an ordinary nudge would.
    w.net['api.anthropic.com'] = 'reset';
    w.net['api.openai.com'] = 'reset';
    await w.pass(90, 5_000);
    w.disarm();
    should(w.sent).have.length(4);
  });

  it('should bring every one of four ferrets in after a silent network, none lost and none twice', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3', 'f4']);
    w.restore();
    await w.pass(30);
    should(w.sent).have.length(3);
    // The network now swallows packets: two silent tests are an outage, so the fourth waits instead of going.
    w.net['api.anthropic.com'] = 'hang';
    w.net['api.openai.com'] = 'hang';
    await w.pass(2 * 60, 5_000);
    should(w.sent).have.length(3);
    // It answers again: the fourth comes, and nobody got a second continue.
    w.restore();
    await w.pass(3 * 60, 5_000);
    w.disarm();
    should([...w.sent].sort()).eql(['f1', 'f2', 'f3', 'f4']);
  });

  it('should not send twice for one unchanged ended turn across overlapping cuts', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    w.restore();
    await w.pass(30);
    should(await w.typedTo('f1')).eql(['continue']);
    w.cut();
    await w.pass(30);
    should(await w.outages()).have.length(2);
    w.restore();
    await w.pass(30);
    w.disarm();
    should(await w.typedTo('f1')).eql(['continue']);
  });

  it('should retry a refused pick-up under the same stable id', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    const send = w.conversation.send;
    const attempts: string[] = [];
    w.conversation.send = async (id, caller, request) => {
      if (request.message === 'continue') {
        attempts.push(request.sendId!);
        if (attempts.length === 1) return { ok: false, error: { code: 'send_refused', message: 'refused' } };
      }
      return await send(id, caller, request);
    };
    w.restore();
    await w.pass(30);
    should(await w.typedTo('f1')).eql([]);
    await w.pass(90);
    w.disarm();
    should(attempts).have.length(2);
    should(attempts[0]).equal(attempts[1]);
    should(await w.typedTo('f1')).eql(['continue']);
  });

  it('should still release later independent ferrets when one full wave is refused', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3', 'f4']);
    const send = w.conversation.send;
    w.conversation.send = async (...args) => {
      if (args[0] !== 'f4' && args[2].message === 'continue')
        return { ok: false, error: { code: 'send_refused', message: 'refused' } };
      return await send(...args);
    };
    w.restore();
    await w.pass(11 * 60);
    w.disarm();
    should(await w.typedTo('f4')).eql(['continue']);
  });

  it('should bound stalled pending receipts without starving a healthy later ferret', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3', 'f4']);
    const send = w.conversation.send;
    const receipt = w.conversation.sendRecord;
    const attempts: string[] = [];
    w.conversation.send = async (id, caller, request) => {
      if (request.message === 'continue' && id !== 'f4') {
        attempts.push(id);
        return { ok: false, error: { code: 'send_refused', message: 'refused before accepting' } };
      }
      return await send(id, caller, request);
    };
    w.conversation.sendRecord = async (id, sendId) =>
      id === 'f4' ? await receipt(id, sendId) : await new Promise<never>(() => {});
    w.restore();
    await w.pass(120, 5_000);
    w.disarm();
    should(attempts).eql(['f1', 'f2', 'f3']);
    should(await w.typedTo('f4')).eql(['continue']);
  });

  it('should not let a candidate that keeps losing its idle proof starve a later ferret', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3', 'f4']);
    const prompt = w.ferrets.prompt.bind(w.ferrets);
    const reads = new Map<string, number>();
    w.ferrets.prompt = async (...args) => {
      const answer = await prompt(...args);
      if (args[0] !== 'f4' && new Error().stack?.includes('190-offline.feature.ts')) {
        const count = (reads.get(args[0]) ?? 0) + 1;
        reads.set(args[0], count);
        if (count % 2 === 0) return { ...answer, turnState: 'working' };
      }
      return answer;
    };
    w.restore();
    await w.pass(11 * 60);
    w.disarm();
    should(reads.get('f1')).be.greaterThan(10);
    should(await w.typedTo('f4')).eql(['continue']);
  });
});

describe('the last check before the Mailbox submit', () => {
  it('should withhold a watcher that takes the pane after the final hold read', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    const prompt = w.ferrets.prompt.bind(w.ferrets);
    let pickupTurnReads = 0;
    w.ferrets.prompt = async (...args) => {
      const answer = await prompt(...args);
      if (args[0] === 'f1' && new Error().stack?.includes('190-offline.feature.ts') && ++pickupTurnReads === 2)
        w.held.add('f1');
      return answer;
    };
    w.restore();
    await w.pass(30);
    w.disarm();
    should(w.held.has('f1')).be.true();
    should(await w.typedTo('f1')).eql([]);
  });

  for (const late of ['hold', 'settings', 'turn', 'question', 'launch'] as const) {
    it(`should re-check ${late} immediately before ordinary ladder admission`, async () => {
      const w = world();
      await w.pass(30);
      w.cut();
      await w.pass(30);
      endTurns(w, ['f1']);
      const harness = (w.ferrets.harness as FakeFerrets['harness']).bind(w.ferrets);
      let readings = 0;
      let changed = false;
      (w.ferrets as { harness: unknown }).harness = async (...args: Parameters<FakeFerrets['harness']>) => {
        const found = await harness(...args);
        if (args[0] === 'f1' && new Error().stack?.includes('190-offline.feature.ts') && ++readings === 3) {
          changed = true;
          if (late === 'hold') w.held.add('f1');
          if (late === 'settings') w.config.set({ enabled: true, mayActAlone: { nudge: false } });
          if (late === 'turn') w.ferrets.setState(ferretId('f1'), 'working');
          if (late === 'question') w.conversation.askQuestion(ferretId('f1'), 'late-question');
          if (late === 'launch') w.ferrets.handle = async () => 'new-launch' as never;
        }
        return found;
      };
      w.restore();
      await w.pass(30);
      w.disarm();
      should(changed).be.true();
      should(await w.typedTo('f1')).eql([]);
    });
  }

  for (const change of ['question', 'disarm', 'hold', 'off'] as const) {
    it(`r3 #1: should withhold a pick-up when ${change} arrives after the durable ladder intent`, async () => {
      const w = world();
      w.cut();
      await w.pass(30);
      endTurns(w, ['f1']);
      const update = w.kernel.state.update;
      let changed = false;
      w.kernel.state.update = async (file, changeState, name) => {
        const result = await update(file, changeState, name);
        if (
          file === WARDEN_STATE &&
          !changed &&
          result.ok &&
          JSON.stringify(result.value).includes('"phase":"intended"')
        ) {
          changed = true;
          if (change === 'question') w.conversation.askQuestion(ferretId('f1'), 'question-after-intent');
          else if (change === 'hold') w.held.add('f1');
          else if (change === 'off') w.config.set({ enabled: true, mayActAlone: { nudge: false } });
          else w.disarm();
        }
        return result;
      };
      w.restore();
      await w.pass(30);
      w.disarm();
      should(changed).be.true();
      should(await w.typedTo('f1')).eql([]);
    });
  }
});

describe('the pick-up never holds the sweep lane', () => {
  it('should release the lane when a pick-up fleet read stalls', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    const list = w.ferrets.list.bind(w.ferrets);
    let inPickup = false;
    let release!: () => void;
    const stall = new Promise<void>(resolve => {
      release = resolve;
    });
    w.ferrets.list = async (...args) => {
      if (new Error().stack?.includes('190-offline.feature.ts')) {
        inPickup = true;
        await stall;
      }
      return await list(...args);
    };
    w.restore();
    await w.pass(30);
    should(inPickup).be.true();
    let completed = false;
    const owner = w
      .subsystem()
      .run(false)
      .finally(() => {
        completed = true;
      });
    await w.pass(90, 5_000);
    const completedWhileStalled = completed;
    w.disarm();
    release();
    await owner;
    should(completedWhileStalled).be.true();
  });

  it('r3 #2: a stalled read inside the ladder gate releases the lane at the deadline, and the next ferret still gets its turn', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2']);
    const prompt = w.ferrets.prompt.bind(w.ferrets);
    let entered = false;
    let release!: () => void;
    const stall = new Promise<void>(resolve => {
      release = resolve;
    });
    w.ferrets.prompt = async (...args) => {
      if (args[0] === 'f1' && new Error().stack?.includes('stuck-gate.ts')) {
        entered = true;
        await stall;
      }
      return await prompt(...args);
    };
    w.restore();
    await w.pass(30);
    should(entered).be.true();
    let completed = false;
    const sweep = w
      .subsystem()
      .run(false)
      .then(() => {
        completed = true;
      });
    try {
      await w.pass(90, 5_000);
      should({ completed, f2: await w.typedTo('f2') }).eql({ completed: true, f2: ['continue'] });
    } finally {
      w.disarm();
      release();
      await sweep;
    }
    // The late completion of the stalled read can never send.
    should(await w.typedTo('f1')).eql([]);
  });
});

describe('pickup reads the verdict, not the network history', () => {
  it('should pick up a closed memory cut even when every network history read and write is lost', async () => {
    const w = world();
    const read = w.kernel.state.read;
    const update = w.kernel.state.update;
    w.kernel.state.read = async (file, name) => {
      if (file === WARDEN_OUTAGES) throw new Error('history unavailable');
      return await read(file, name);
    };
    w.kernel.state.update = async (file, change, name) => {
      if (file === WARDEN_OUTAGES) throw new Error('history write lost');
      return await update(file, change, name);
    };
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    await w.pass(10 * 60);
    should(w.sent).eql([]);
    w.restore();
    await w.pass(60);
    w.disarm();
    should(await w.typedTo('f1')).eql(['continue']);
  });

  it('should never start from a closed history row when the verdict has seen no outage', async () => {
    const w = world();
    const now = w.kernel.clock.nowMs();
    await w.kernel.state.write(WARDEN_OUTAGES, { format: 1, outages: [{ since: now - 600_000, until: now }] });
    endTurns(w, ['f1']);
    await w.pass(60);
    w.disarm();
    should(await w.typedTo('f1')).eql([]);
  });
});
