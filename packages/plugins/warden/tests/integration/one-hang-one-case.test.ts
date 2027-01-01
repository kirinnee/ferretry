import { describe, it } from 'bun:test';
import should from 'should';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { CALM, LOAD, TOLD, world } from '../support/ladder-world.ts';

/**
 * A ferret that hangs is ONE case, through the real subsystem: one letter to its lead, the next one above when nothing was done about it,
 * and one item of the owner at the very end. The ladder itself (nudge, interrupt, stop) has its own file, `stuck-ladder.test.ts`.
 */

describe('one ferret that hangs is one case', () => {
  const quiet = { enabled: true, layers: { jev: false, llm: false }, mayActAlone: { kill: false } };
  const watch = async (w: ReturnType<typeof world>, minutes: number): Promise<void> => {
    for (let at = 0; at < minutes; at += 5) {
      await w.pass(5 * 60);
      await w.sweep();
    }
  };

  it('should be one ordinary message to the lead the owner chats with, and nothing on the agenda for ten minutes', async () => {
    const w = world({ chats: true, config: quiet });
    await watch(w, 30);
    should(w.pressed).eql(['f1']);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
    should(await w.items()).eql([]);
  });

  it('should be ONE item when the lead has the word, does nothing for ten minutes and nobody is above', async () => {
    for (const chats of [true, undefined] as const) {
      const w = world({ ...(chats === undefined ? { rests: true as const } : { chats }), config: quiet });
      await watch(w, 45);
      should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
      should(await w.items()).have.length(1);
      should(await w.buzzes()).equal(0);
    }
  });

  it('should be ONE item when that lead does not take it for ten minutes and nobody is above, gone once the ferret works again', async () => {
    const w = world({ chats: 'deaf', config: quiet });
    await watch(w, 30);
    should(await w.items()).eql([]);
    await watch(w, 25);
    const items = await w.items();
    should(items).have.length(1);
    should(items[0]).endWith('does not answer');
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);

    w.modelWrote('f1', new Date(w.clock.nowMs()).toISOString());
    w.panes.samples.f1 = { paneHash: 'works', subprocessAlive: true, subprocessKey: 'pid:2' };
    await watch(w, 10);
    should(await w.items()).eql([]);
  });

  /** It works for a minute, then its screen stands still. */
  const freezes = async (w: ReturnType<typeof world>): Promise<void> => {
    for (const pane of ['reading the files', 'writing the first part']) {
      w.panes.samples.f1 = { pane, paneHash: pane, subprocessAlive: false };
      await w.pass(60);
    }
  };

  describe.each(['busy', 'unreadable'] as const)('while the Warden’s own words wait in its queue (%s)', queueWaits => {
    it('should be ONE letter to the lead', async () => {
      const w = world({ chats: true, config: quiet, queueWaits });
      await freezes(w);
      await watch(w, 50);
      should(await w.typedTo('boss')).have.length(1);
      should(await w.items()).have.length(1);
    });

    it('should be ONE item of the owner where nobody leads', async () => {
      const w = world({ lead: false, config: quiet, queueWaits });
      await freezes(w);
      await watch(w, 50);
      should(await w.items()).have.length(1);
      should(await w.buzzes()).equal(1);
    });
  });

  it('should still say that a word of another ferret waits in its queue', async () => {
    const w = world({ chats: true, config: quiet, queueWaits: 'unreadable' });
    await w.anotherWrites();
    await watch(w, 50);
    const typed = await w.typedTo('boss');
    should(typed.filter(text => text.includes('1 message waiting'))).have.length(1);
    should(typed).have.length(2);
  });

  it('should wait for a lead whose box holds the owner’s words, and be no item of theirs when they send them', async () => {
    const w = world({ chats: true, config: quiet });
    w.atLead.words = true;
    await watch(w, 65);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);
    should(await w.items()).eql([]);
    w.atLead.words = false;
    await watch(w, 5);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
    should(await w.items()).eql([]);
  });

  it('should wait for a lead in the middle of a turn, and be no item when it hears at the end of it', async () => {
    const w = world({ chats: true, config: quiet });
    w.atLead.busy = true;
    await watch(w, 65);
    should(await w.items()).eql([]);
    w.atLead.busy = false;
    await watch(w, 5);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
    should(await w.items()).eql([]);
  });

  it('should be nothing for anybody else while the lead’s turn runs and the letter in it has no proof yet', async () => {
    const w = world({ chats: true, config: quiet });
    const turn = (turnState: 'working' | 'your-turn'): void =>
      w.ferrets.setPrompt(ferretId('boss'), { turnState, turnStateAt: new Date(w.clock.nowMs()).toISOString() });
    turn('working');
    w.atLead.busy = 'unproven';
    await watch(w, 65);
    should(await w.items()).eql([]);
    turn('your-turn');
    w.atLead.busy = false;
    await watch(w, 5);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
    should(await w.items()).eql([]);

    // The turn ends and there is still no proof: the lead is passed over ten minutes later.
    const lost = world({ chats: true, config: quiet });
    lost.ferrets.setPrompt(ferretId('boss'), { turnState: 'working' });
    lost.atLead.busy = 'unproven';
    await watch(lost, 40);
    should(await lost.items()).eql([]);
    const turnStateAt = new Date(lost.clock.nowMs()).toISOString();
    lost.ferrets.setPrompt(ferretId('boss'), { turnState: 'your-turn', turnStateAt });
    await watch(lost, 15);
    should(await lost.items()).have.length(1);
  });

  describe.each([false, true])(
    'when the machine is full as it is found and the Escape comes later (restart: %p)',
    restart => {
      const heldThenPressed = async (w: ReturnType<typeof world>): Promise<void> => {
        await freezes(w);
        await watch(w, 30);
        should(w.pressed).eql([]);
        if (restart) {
          // Nobody says that it is frozen for a quarter of an hour: the monitor looks at it anew.
          w.restart();
          await watch(w, 40);
          should(await w.everItems()).have.length(1);
        }
        w.machine.hold = CALM;
        await watch(w, 30);
        should(w.pressed).eql(['f1']);
      };

      it('should be ONE letter to the lead and ONE item at the end, and a new letter for a new hang', async () => {
        const w = world({ chats: true, config: quiet, machine: LOAD, refuseWords: true });
        await heldThenPressed(w);
        const first = await w.typedTo('boss');
        should(first).have.length(1);
        should(first[0]).containEql('The Warden did nothing to it');
        should(await w.everItems()).have.length(1);

        w.modelWrote('f1', new Date(w.clock.nowMs()).toISOString());
        w.panes.samples.f1 = { paneHash: 'works', subprocessAlive: true, subprocessKey: 'pid:2' };
        await watch(w, 10);
        should(await w.items()).eql([]);
        await freezes(w);
        await watch(w, 50);
        should(await w.typedTo('boss')).have.length(2);
      });

      it('should ask the lead once about the stop, when the Warden then stops the ferret', async () => {
        const w = world({ chats: true, config: { ...quiet, mayActAlone: { kill: true } }, machine: LOAD });
        await heldThenPressed(w);
        should(w.ferrets.stops).have.length(1);
        const typed = await w.typedTo('boss');
        should(typed).have.length(2);
        should(typed[0]).containEql('The Warden did nothing to it');
        should(typed[1]).containEql('the Warden stopped it');
        should(typed[1]).containEql('fy resume f1');
      });

      it('should be ONE item where nobody leads, and one buzz', async () => {
        const w = world({ lead: false, config: quiet, machine: LOAD, refuseWords: true });
        await freezes(w);
        await watch(w, 30);
        should(await w.everItems()).have.length(1);
        if (restart) w.restart();
        for (let at = 0; at < 40; at += 5) {
          await watch(w, 5);
          should(await w.items()).have.length(1);
        }
        should(await w.everItems()).have.length(1);
        w.machine.hold = CALM;
        await watch(w, 30);
        should(w.pressed).eql(['f1']);
        should(await w.items()).have.length(1);
        should(await w.buzzes()).equal(1);
      });
    },
  );

  it('should be over when it works again while Ferretry starts, and a later hang be a new letter', async () => {
    const w = world({ chats: true, config: quiet, machine: LOAD });
    await freezes(w);
    await watch(w, 25);
    should(await w.typedTo('boss')).have.length(1);
    w.modelWrote('f1', new Date(w.clock.nowMs()).toISOString());
    w.restart();
    await watch(w, 5);
    should(await w.items()).eql([]);
    await freezes(w);
    await watch(w, 25);
    should(await w.typedTo('boss')).have.length(2);
  });

  it('should give a lead that sent its ferret something its time once more, and then be an item', async () => {
    const w = world({ chats: true, config: quiet });
    await watch(w, 25);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
    await w.leadSends();
    await watch(w, 15);
    should(await w.items()).eql([]);
    await watch(w, 20);
    should(await w.everItems()).have.length(1);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
  });

  it('should be one item after two hours when the owner still holds the only lead', async () => {
    const w = world({ chats: true, config: quiet });
    w.atLead.held = true;
    await watch(w, 120);
    should(await w.items()).eql([]);
    await watch(w, 35);
    should(await w.items()).have.length(1);
  });

  it('should go to the lead first also where the Warden may not nudge, and be one item for a ferret nobody leads', async () => {
    const mayNot = { ...quiet, mayActAlone: { kill: false, nudge: false } };
    const led = world({ chats: true, config: mayNot });
    await watch(led, 25);
    should((await led.typedTo('boss')).filter(text => text.includes('The Warden did nothing to it'))).have.length(1);
    should(await led.items()).eql([]);
    for (const config of [quiet, mayNot]) {
      const alone = world({ lead: false, config });
      await watch(alone, 40);
      should(await alone.items()).have.length(1);
      should(await alone.buzzes()).equal(1);
    }
  });
});
