import { describe, it } from 'bun:test';
import should from 'should';
import { HANG_RULES as quiet, TOLD, freezes, watch, world } from '../support/ladder-world.ts';
import { realMailbox } from '../support/real-mailbox.ts';

/**
 * A ferret that hangs is ONE case, through the real subsystem: one letter to its lead, the next one above when nothing was done about it,
 * and one item of the owner at the very end. The ladder itself (nudge, interrupt, stop) has its own file, `stuck-ladder.test.ts`.
 */

describe('one ferret that hangs is one case', () => {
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
      should(await w.buzzes()).equal(1);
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
    should(await w.buzzes()).equal(1);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);

    w.modelWrote('f1', new Date(w.clock.nowMs()).toISOString());
    w.panes.samples.f1 = { paneHash: 'works', subprocessAlive: true, subprocessKey: 'pid:2' };
    await watch(w, 10);
    should(await w.items()).eql([]);
  });

  describe.each(['busy', 'unreadable'] as const)('while the Warden’s own words wait in its queue (%s)', queueWaits => {
    it('should be ONE letter to the lead', async () => {
      const w = world({ chats: true, config: quiet, queueWaits });
      await freezes(w);
      await watch(w, 50);
      should(await w.typedTo('boss')).have.length(1);
      should(await w.items()).have.length(1);
      should(await w.buzzes()).equal(1);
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

  it.each(['send_unconfirmed', 'session_send_failed'] as const)(
    'should be nothing for anybody else while the lead’s turn runs and the letter in it has no proof yet (%s)',
    async unproven => {
      const w = world({ chats: true, config: quiet });
      await w.leadTurn('working');
      w.atLead.busy = unproven;
      await watch(w, 65);
      should(await w.items()).eql([]);
      await w.leadTurn('idle');
      w.atLead.busy = false;
      await watch(w, 5);
      should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
      should(await w.items()).eql([]);

      // The turn ends and there is still no proof: the lead is passed over ten minutes later.
      const lost = world({ chats: true, config: quiet });
      await lost.leadTurn('working');
      lost.atLead.busy = unproven;
      await watch(lost, 40);
      should(await lost.items()).eql([]);
      await lost.leadTurn('idle');
      await watch(lost, 15);
      should(await lost.items()).have.length(1);
      should([await w.buzzes(), await lost.buzzes()]).eql([0, 1]);
    },
  );

  it('should be the same over the real Mailbox, which refuses a letter that was typed and not proven', async () => {
    for (const proof of ['comes', 'never comes'] as const) {
      const mailbox = await realMailbox('2026-12-18T18:00:00.000Z');
      const w = world({ chats: true, config: quiet, mailbox });
      await w.leadTurn('working');
      await watch(w, 65);
      should(mailbox.typed).have.length(1);
      should(mailbox.answers).containEql('send_unconfirmed');
      should(await w.items()).eql([]);
      if (proof === 'comes') mailbox.shows();
      await w.leadTurn('idle');
      await watch(w, 5);
      should(await w.items()).eql([]);
      should(mailbox.answers.at(-1)).equal(proof === 'comes' ? 'delivered' : 'send_unconfirmed');
      // The lead does nothing about it, so the next one above hears it, once.
      await watch(w, 15);
      should(await w.everItems()).have.length(1);
      should(await w.buzzes()).equal(1);
      should(mailbox.typed).have.length(1);
      // It says what the Warden did last, not what stood in the letter of an hour ago.
      should(await w.itemSays()).containEql('pressed Escape');
    }
  });

  it('should give a lead that sent its ferret something its time once more, and then be an item', async () => {
    const w = world({ chats: true, config: quiet });
    await watch(w, 25);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
    await w.leadSends();
    await watch(w, 5);
    should(await w.items()).eql([]);
    await watch(w, 15);
    should(await w.everItems()).have.length(1);
    should(await w.buzzes()).equal(1);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
  });

  it('should be one item after two hours when the owner still holds the only lead', async () => {
    const w = world({ chats: true, config: quiet });
    w.atLead.held = true;
    await watch(w, 120);
    should(await w.items()).eql([]);
    await watch(w, 35);
    should(await w.items()).have.length(1);
    should(await w.buzzes()).equal(1);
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
