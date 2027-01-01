import { describe, it } from 'bun:test';
import should from 'should';
import { CALM, HANG_RULES as quiet, LOAD, freezes, watch, world } from '../support/ladder-world.ts';

/**
 * One hang over a longer time, through the real subsystem: the machine is full as it is found, Ferretry starts again in the middle of it,
 * and the ferret works again. Who hears of it, and when nobody does any more, has its own file, `one-hang-one-case.test.ts`.
 */

describe('one hang over a longer time', () => {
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
        should(await w.buzzes()).equal(1);

        w.modelWrote('f1', new Date(w.clock.nowMs()).toISOString());
        w.panes.samples.f1 = { paneHash: 'works', subprocessAlive: true, subprocessKey: 'pid:2' };
        await watch(w, 10);
        should(await w.items()).eql([]);
        await freezes(w);
        await watch(w, 50);
        should(await w.typedTo('boss')).have.length(2);
        // A new hang is a new item, with an alert of its own.
        should([(await w.everItems()).length, await w.buzzes()]).eql([2, 2]);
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

      it('should not alert again where nobody leads, when the item about the Escape takes the place of the first', async () => {
        const w = world({ lead: false, config: quiet, machine: LOAD, refuseWords: true });
        await freezes(w);
        await watch(w, 30);
        if (restart) w.restart();
        await watch(w, 40);
        w.machine.hold = CALM;
        // A sweep at every look: the first item goes in one and the next comes after it.
        for (let look = 0; look < 60; look += 1) {
          await w.pass(30);
          await w.sweep();
          should((await w.items()).length).be.belowOrEqual(1);
        }
        should(w.pressed).eql(['f1']);
        should(await w.items()).have.length(1);
        should(await w.itemSays()).containEql('pressed Escape');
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

  it.each([
    ['prints', (at: number) => `line ${String(at)}`],
    ['is silent', () => ''],
  ] as const)('should not be told as a long thought once it goes on with a command that %s', async (_how, prints) => {
    const w = world({ chats: true, config: quiet, machine: LOAD });
    await freezes(w);
    await watch(w, 40);
    const before = (await w.typedTo('boss')).length;
    should(await w.items()).have.length(1);
    w.modelWrote('f1', new Date(w.clock.nowMs()).toISOString());
    let look = 0;
    const runs = async (looks: number): Promise<void> => {
      for (const end = look + looks; look < end; ) {
        look += 1;
        const pane = `${prints(look)}\n✢ Running… (${String(look)}m 5s · ↓ 1.2k tokens · esc to interrupt)`;
        w.panes.samples.f1 = { pane, paneHash: pane, subprocessAlive: true, subprocessKey: 'pid:2' };
        await w.pass(30);
        if (look % 2 === 0) await w.sweep();
      }
    };
    // The item that stands goes within five minutes, with the command still running.
    await runs(10);
    should(await w.items()).eql([]);
    await runs(10);
    should((await w.typedTo('boss')).slice(before)).eql([]);
    should(await w.items()).eql([]);
    if (prints(1) !== '') return;
    // Silent for good: that is a hang of its own, and its lead hears of it once.
    await runs(180);
    should((await w.typedTo('boss')).slice(before)).have.length(1);
  });

  it.each([
    ['the screen stands still', () => 'waiting'],
    [
      'the clock of the harness runs',
      (at: number) => `✢ Running… (${String(at)}m 5s · ↓ 1.2k tokens · esc to interrupt)`,
    ],
  ] as const)(
    'should stay ONE item, with one buzz, of a command that stands still, also when Ferretry starts again, while %s',
    async (_what, screen) => {
      const w = world({ lead: false, config: quiet });
      const looks = async (from: number, to: number, item?: 'there'): Promise<void> => {
        for (let at = from; at < to; at += 5) {
          const pane = screen(at);
          w.panes.samples.f1 = { pane, paneHash: pane, subprocessAlive: true, subprocessKey: 'pid:2' };
          await watch(w, 5);
          if (item === 'there') should(await w.items()).have.length(1);
        }
      };
      await looks(5, 65);
      should(await w.items()).have.length(1);
      w.restart();
      await looks(65, 125, 'there');
      should(await w.everItems()).have.length(1);
      should(await w.buzzes()).equal(1);
    },
  );

  it('should still go on up when Ferretry starts again after the lead has the letter, and stay ONE item over the next start', async () => {
    // A full machine and no word that can be typed: the ladder keeps no case of it, so after a start only the mark knows of the hang.
    const w = world({ chats: true, config: quiet, machine: LOAD, refuseWords: true });
    await freezes(w);
    for (let at = 0; at < 60 && (await w.typedTo('boss')).length === 0; at += 5) await watch(w, 5);
    should(await w.typedTo('boss')).have.length(1);
    should(await w.everItems()).eql([]);
    w.restart();
    await watch(w, 15);
    should(await w.items()).have.length(1);
    w.restart();
    for (let at = 0; at < 30; at += 5) {
      await watch(w, 5);
      should(await w.items()).have.length(1);
    }
    should(await w.everItems()).have.length(1);
    should(await w.typedTo('boss')).have.length(1);
    should(await w.buzzes()).equal(1);
  });

  it('should not alert again when the owner put the item away, the lead ends and Ferretry starts again, while it still hangs', async () => {
    const w = world({ chats: true, config: quiet, machine: LOAD, refuseWords: true });
    await freezes(w);
    await watch(w, 40);
    should([(await w.items()).length, await w.buzzes()]).eql([1, 1]);
    await w.gotIt();
    should(await w.items()).eql([]);
    await w.leadEnds();
    w.restart();
    await watch(w, 45);
    should(await w.buzzes()).equal(1);
  });

  describe.each([
    ['its lead', { chats: true }],
    ['the owner, where nobody leads', { lead: false }],
  ] as const)('told to %s', (_who, options) => {
    it.each([
      [
        'a command runs and prints',
        { pane: 'line 1', paneHash: 'line 1', subprocessAlive: true, subprocessKey: 'pid:2' },
      ],
      ['its counters rise', undefined],
    ] as const)('should be over when %s, though the model writes nothing', async (_what, sample) => {
      const w = world({ ...options, config: quiet, machine: LOAD, refuseWords: true });
      await freezes(w);
      await watch(w, 40);
      should(await w.items()).have.length(1);
      for (let look = 1; look <= 3; look += 1) {
        const pane = `✢ Fixing… (${String(look)}m 45s · ↓ ${String(16 + look)}.2k tokens)`;
        w.panes.samples.f1 = sample ?? { pane, paneHash: pane, subprocessAlive: false };
        await watch(w, 5);
      }
      should(await w.items()).eql([]);
      should(await w.everItems()).have.length(1);
      should(await w.buzzes()).equal(1);
    });
  });
});
