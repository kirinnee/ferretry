import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { findAll } from '../../daemon/ask-reads.ts';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { StateLeadTold } from '../../daemon/adapters/state-store.ts';
import { StateStops } from '../../daemon/adapters/stops-store.ts';
import { parseStopsMemory } from '../../daemon/lib/stop-points.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { likeMailbox } from '../support/like-mailbox.ts';

/**
 * The lead hears what became of a ferret that died, through the real subsystem: one message through Conversation to the
 * live autonomous lead, a quiet notice for the owner when nobody leads the ferret, and never more than one per death.
 *
 * A ferret that died and was NOT started again, with somebody to decide, is a STOP (`stop-ladder-service.ts`): the ladder asks the
 * lead (one real message, after the one-message window of 60 seconds and one of its own ticks of 10 seconds, never inside the sweep)
 * and tells the owner through ONE joint item ("A stop needs you") when nobody can be asked or nobody answered within 30 minutes of
 * the stop. A ferret the Warden started again is still told by the lead teller, in the sweep.
 */

const DIED_AT = Date.parse('2026-11-07T11:59:00.000Z');

/** The ladder looks every ten seconds; the world steps a clock in fives, like the stop check's. */
const TICK = 5_000;
/** What a stop waits before its first question: the one-message window (one minute) and a tick. */
const FIRST_QUESTION_MS = 70_000;
/** A stop reaches the owner within this long of the stop itself (three steps of ten minutes). */
const HARD_END_MS = 31 * 60_000;

const disarms: Array<() => void> = [];
afterEach(() => {
  for (const disarm of disarms.splice(0)) disarm();
});

function world(
  options: {
    /** `false`: the machine's Auto-resume is off, so the dead ferret is left (and its lead says why). */
    readonly autoResume?: boolean;
    readonly parent?: { readonly state?: FerretSummary['state']; readonly mode?: 'auto' | 'interactive' };
    /** The dead ferret's own parent id; absent: it is a top-level ferret. */
    readonly orphan?: boolean;
    readonly refusedResume?: boolean;
    /** A lead above the lead: `'interactive'` is a ferret a person drives. */
    readonly grandparent?: boolean | 'interactive';
    /** The owner holds the lead's screen; `true`: every ferret's. */
    readonly held?: boolean | 'boss';
    readonly sentinel?: string;
    readonly unconfirmed?: boolean;
    /** The code Mailbox refuses every message to the lead with. */
    readonly refusesBoss?: string;
  } = {},
) {
  const fake = fakeKernel({ config: wardenConfig(), start: '2026-11-07T12:00:00.000Z' });
  const ferrets = new FakeFerrets();
  if (options.refusedResume)
    ferrets.resume = async () => ({
      ok: false,
      error: { code: 'failed', reason: options.sentinel ?? 'its folder is gone' },
    });
  const conversation = fakeConversation();
  if (options.unconfirmed)
    conversation.send = async (ferret, _caller, request) => ({
      ok: true,
      value: { ferret, disposition: 'sent', fate: 'accepted', sendId: request.sendId },
    });
  likeMailbox(conversation, ferrets);
  const { refusesBoss } = options;
  if (refusesBoss !== undefined) {
    const send = conversation.send.bind(conversation);
    conversation.send = async (ferret, caller, request) =>
      ferret === ferretId('boss')
        ? { ok: false, error: { code: refusesBoss, message: 'nothing proved it landed' } }
        : await send(ferret, caller, request);
  }
  const { store, asks } = wardenAsks();
  if (options.parent !== undefined)
    ferrets.add({
      id: ferretId('boss'),
      mode: options.parent.mode ?? 'auto',
      state: options.parent.state ?? 'working',
      ...(options.grandparent ? { parent: ferretId('top') } : {}),
    });
  if (options.grandparent)
    ferrets.add({
      id: ferretId('top'),
      mode: options.grandparent === 'interactive' ? 'interactive' : 'auto',
      state: 'working',
    });
  ferrets.add({
    id: ferretId('dead'),
    mode: 'auto',
    state: 'stopped',
    stateAt: instantFromEpochMs(DIED_AT),
    cause: { kind: 'terminal_gone' },
    ...(options.parent === undefined ? {} : { parent: ferretId('boss') }),
  });
  ferrets.setBootId('current-boot');
  ferrets.setCauses(ferretId('dead'), {
    kind: 'read',
    causes: [
      {
        at: instantFromEpochMs(DIED_AT - 60_000),
        act: 'start',
        actor: { kind: 'owner' },
        bootId: 'current-boot',
      },
    ],
  });
  const runtimes = fakeRuntimes();
  runtimes.setAutoResume(options.autoResume ?? true);
  let resumes = 0;
  const refused = ferrets.resume.bind(ferrets);
  ferrets.resume = async (...args: Parameters<typeof refused>) => {
    resumes += 1;
    return await refused(...args);
  };
  const subsystem = createWardenSubsystem({
    kernel: {
      ...fake.kernel,
      redaction: {
        read: async work =>
          await fake.kernel.redaction.read(
            async scope =>
              await work({
                ...scope,
                text: text =>
                  scope.text(options.sentinel === undefined ? text : text.replaceAll(options.sentinel, '[masked]')),
              }),
          ),
      },
    },
    accounts: () =>
      ({ ownerHold: (id: string) => (options.held === 'boss' ? id === 'boss' : (options.held ?? false)) }) as never,
    ferrets,
    conversation,
    asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => runtimes,
  });
  disarms.push(subsystem.arm());
  const settle = async (): Promise<void> => {
    // Turns of the event loop, not timers of 2 ms: one `pass` of half an hour is hundreds of ticks (as in `ladder-world.ts`).
    for (let turn = 0; turn < 4; turn += 1) await Bun.sleep(0);
  };
  return {
    ...fake,
    ferrets,
    asks,
    store,
    /** How many times the Warden asked Ferrets to start the dead ferret. */
    resumed: () => resumes,
    sweep: async () => {
      const result = await subsystem.run(false);
      await new Promise(resolve => setTimeout(resolve, 10));
      return result;
    },
    /** Time passes the way the ladder sees it: its own looks, every ten seconds, never inside a sweep. */
    pass: async (ms: number): Promise<void> => {
      for (let elapsed = 0; elapsed < ms; elapsed += TICK) {
        await fake.clock.advance(TICK);
        await settle();
      }
    },
    /** The open points the ladder keeps, with who was asked. */
    points: async () => Object.values(parseStopsMemory(await new StateStops(fake.kernel.state).read()).points),
    /** The owner's ONE joint item for the stops that need them. */
    ownerItems: async () =>
      (
        await Promise.all(
          (
            await findAll(asks, { state: ['open'] })
          ).map(async ask => {
            const shown = await asks.show(ask.id);
            return { title: ask.title, key: String(shown?.raiseKey), text: JSON.stringify(shown) };
          }),
        )
      ).filter(ask => ask.key.includes('warden-stops')),
    /** What was typed to a ferret, as its messages. */
    typedTo: async (ferret: string) => (await conversation.sends(ferretId(ferret))).sends.map(send => send.message),
    /** Everything open on the owner's agenda: its title, and all it says. */
    items: async () =>
      await Promise.all(
        (await findAll(asks, { state: ['open'] })).map(async ask => ({
          title: ask.title,
          text: JSON.stringify(await asks.show(ask.id)),
        })),
      ),
    /** The quiet notices on the owner's list that tell of a death. */
    notices: async () =>
      (
        await Promise.all(
          (
            await findAll(asks, { state: ['open'] })
          ).map(async ask => ({
            title: ask.title,
            key: String((await asks.show(ask.id))?.raiseKey),
          })),
        )
      ).filter(ask => ask.key.includes('warden-lead-report')),
  };
}

describe('a ferret that died, and its lead', () => {
  it('should not mark a reserved or uncertain send as asked, and fall back quietly to the owner at the hard end', async () => {
    // Arrange: the lead's surface answers "accepted", never "delivered"
    const w = world({ autoResume: false, parent: {}, unconfirmed: true });
    await w.sweep();

    // Act: the ladder tries the lead on every look, then the stop reaches its hard end
    await w.pass(FIRST_QUESTION_MS);
    const early = await w.ownerItems();
    await w.pass(HARD_END_MS);

    // Assert: a lead that could not be asked for a whole step is written into the stop as asked at that time (his step is over and he is passed over), and the owner heard once, through the one joint item
    should((await w.points()).map(point => point.asked.length)).eql([1]);
    should(early).eql([]);
    should(await w.ownerItems()).have.length(1);
    should(await w.notices()).eql([]);
    should((await new StateLeadTold(w.kernel.state).read()) ?? {}).eql({});
  });
  it('should mask provider refusal secrets through the existing Warden redactor for lead and owner reports', async () => {
    const sentinel = 'SENTINEL_PRIVATE_PROVIDER_VALUE';
    for (const parent of [undefined, {}]) {
      const w = world({ refusedResume: true, sentinel, ...(parent === undefined ? {} : { parent }) });
      await w.sweep();
      await w.pass(FIRST_QUESTION_MS);
      const texts =
        parent === undefined
          ? await Promise.all((await findAll(w.asks, { state: ['open'] })).map(async row => await w.asks.show(row.id)))
          : await w.typedTo('boss');
      should(JSON.stringify(texts)).not.containEql(sentinel);
      should(JSON.stringify(texts)).containEql('[masked]');
      should(JSON.stringify(await new StateLeadTold(w.kernel.state).read())).not.containEql(sentinel);
      should(JSON.stringify(await w.points())).not.containEql(sentinel);
    }
  });
  it('should hand a normal refused revival to the next lead without retrying the revival', async () => {
    const w = world({ refusedResume: true, parent: {}, grandparent: true });
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);
    should(await w.typedTo('boss')).have.length(1);
    await w.ferrets.stop(ferretId('boss'), 'polite', 'done');
    await w.sweep();
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);
    should(await w.typedTo('top')).have.length(1);
    should((await w.typedTo('top'))[0]).containEql('its folder is gone');
    should(w.resumed()).equal(1);
  });

  it('should leave an owner-held lead surface alone and fall back quietly', async () => {
    const w = world({ autoResume: false, parent: {}, held: true });
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);
    should(await w.typedTo('boss')).have.length(0);
    should(await w.ownerItems()).eql([]);
    await w.pass(HARD_END_MS);
    should(await w.typedTo('boss')).have.length(0);
    should(await w.ownerItems()).have.length(1);
  });
  it('should tell its live autonomous lead once, with the real reason and the commands, however many sweeps see it', async () => {
    // Arrange
    const w = world({ autoResume: false, parent: {} });

    // Act: the sweep sees the death three times; the ladder looks many times
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);
    await w.sweep();
    await w.pass(60_000);
    await w.sweep();

    // Assert
    const typed = await w.typedTo('boss');
    should(typed).have.length(1);
    should(typed[0]).containEql('a stop needs your answer');
    should(typed[0]).containEql('dead');
    should(typed[0]).containEql('automatic restart is switched off');
    should(typed[0]).containEql('fy resume dead');
    should(typed[0]).containEql('fy ferret move dead -a <runtime>');
    should(await w.notices()).eql([]);
    should(await w.ownerItems()).eql([]);
    should(await w.typedTo('dead')).eql([]);
  });

  it('should give the owner one quiet notice when nobody leads the ferret, and type into no ferret', async () => {
    // Arrange
    const w = world({ autoResume: false });

    // Act
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);
    await w.sweep();
    await w.pass(60_000);

    // Assert: one joint item, naming the ferret that died
    const items = await w.ownerItems();
    should(items).have.length(1);
    should(items[0]?.title).equal('A stop needs you');
    should(items[0]?.text).containEql('dead');
    should(await w.typedTo('dead')).eql([]);
  });

  it('should ask a ferret the owner drives LAST, once, through its ordinary queue, and tell the owner only after that', async () => {
    // Arrange: the lead of the dead ferret is a ferret a person drives
    const w = world({ autoResume: false, parent: { mode: 'interactive' } });

    // Act
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);
    const early = await w.ownerItems();
    await w.pass(HARD_END_MS);
    await w.sweep();

    // Assert: one question, only through the queue (never into the dead ferret); the owner's one item comes after its step
    const typed = await w.typedTo('boss');
    should(typed).have.length(1);
    should(typed[0]).containEql('a stop needs your answer');
    should(await w.typedTo('dead')).eql([]);
    should(early).eql([]);
    should(await w.ownerItems()).have.length(1);
    should(await w.notices()).eql([]);
  });

  it('should pass over a lead that ended and ask the ferret the owner drives above it, last', async () => {
    // Arrange: boss ended; top, above it, is driven by a person
    const w = world({ parent: { state: 'stopped' }, grandparent: 'interactive' });

    // Act
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);

    // Assert
    should(await w.typedTo('boss')).eql([]);
    const typed = await w.typedTo('top');
    should(typed).have.length(1);
    should(typed[0]).containEql('its parent is stopped');
    should(await w.ownerItems()).eql([]);
    await w.pass(HARD_END_MS);
    should(await w.typedTo('top')).have.length(1);
    should(await w.ownerItems()).have.length(1);
  });

  it('should type nothing into a ferret the owner drives while the owner holds its screen, and tell the owner after the hard end', async () => {
    // Arrange: nothing is ever sent over a half-written text or a held screen, and no key is pressed
    const w = world({ autoResume: false, parent: { mode: 'interactive' }, held: true });

    // Act
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);
    should(await w.typedTo('boss')).eql([]);
    await w.pass(HARD_END_MS);

    // Assert
    should(await w.typedTo('boss')).eql([]);
    should(await w.ownerItems()).have.length(1);
  });

  it('should tell the lead once when the Warden did revive the ferret, and the owner nothing', async () => {
    // Arrange
    const w = world({ parent: {} });

    // Act
    await w.sweep();
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);

    // Assert: the lead teller's message, in the sweep; no stop, so the ladder says nothing
    should(w.ferrets.resumes.map(entry => entry.ferret)).eql([ferretId('dead')]);
    const typed = await w.typedTo('boss');
    should(typed).have.length(1);
    should(typed[0]).containEql('The Warden has started it again');
    should(await w.notices()).eql([]);
    should(await w.ownerItems()).eql([]);
  });

  it('should tell a lead the owner chats with the same, by one ordinary message, and the owner nothing', async () => {
    // Arrange: Mailbox refuses such a lead the passive notice
    const w = world({ parent: { mode: 'interactive' } });

    // Act
    await w.sweep();
    await w.sweep();
    const early = await w.typedTo('boss');
    await w.pass(FIRST_QUESTION_MS);

    // Assert: it waited a minute for others to go with it
    should(early).eql([]);
    const typed = await w.typedTo('boss');
    should(typed).have.length(1);
    should(typed[0]).containEql('The Warden has started it again');
    should(await w.notices()).eql([]);
    should(await w.ownerItems()).eql([]);
  });

  it('should not say that a lead at work did not hear a word that was typed to it and not proven, until ten minutes after its turn', async () => {
    // Arrange
    const w = world({ parent: { mode: 'interactive' }, refusesBoss: 'send_unconfirmed' });
    const unheard = async () => (await w.items()).filter(item => item.title.endsWith('did not hear the Warden'));
    await w.sweep();

    // Act
    await w.pass(30 * 60_000);
    const atWork = await unheard();
    const boss = await w.ferrets.get(ferretId('boss'));
    if (boss === undefined) throw new Error('no lead');
    w.ferrets.add({ ...boss, state: 'idle', stateAt: instantFromEpochMs(w.clock.nowMs()) });
    await w.pass(5 * 60_000);
    const early = await unheard();
    await w.pass(7 * 60_000);

    // Assert
    should(atWork).eql([]);
    should(early).eql([]);
    should(await unheard()).have.length(1);
  });

  it.each([
    ['send_unconfirmed', 0],
    ['session_launching', 1],
  ] as const)(
    'should give a ferret the owner drives its step for a question Mailbox refuses with %s: %p items at once',
    async (refusesBoss, items) => {
      // Arrange: the question may be with it, unless nothing was kept
      const w = world({ autoResume: false, parent: { mode: 'interactive' }, refusesBoss });

      // Act
      await w.sweep();
      await w.pass(FIRST_QUESTION_MS);
      const early = await w.ownerItems();
      await w.pass(HARD_END_MS);

      // Assert
      should(early).have.length(items);
      should(await w.ownerItems()).have.length(1);
    },
  );

  it('should tell the next lead above, one that works alone, what a held lead did not hear for ten minutes', async () => {
    // Arrange
    const w = world({ parent: { mode: 'interactive' }, grandparent: true, held: 'boss' });

    // Act
    await w.sweep();
    await w.pass(10 * 60_000);
    const early = await w.typedTo('top');
    await w.pass(2 * 60_000);

    // Assert
    should(early).eql([]);
    const typed = await w.typedTo('top');
    should(typed).have.length(1);
    should(typed[0]).containEql('The Warden has started it again');
    should(await w.typedTo('boss')).eql([]);
    should(await w.items()).eql([]);
  });

  it('should give the owner one notice of what a held lead did not hear, once it ended and nobody is above', async () => {
    // Arrange
    const w = world({ parent: { mode: 'interactive' }, held: 'boss' });
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);
    should(await w.items()).eql([]);

    // Act
    await w.ferrets.stop(ferretId('boss'), 'polite', 'done');
    await w.pass(60_000);

    // Assert
    const unheard = (await w.items()).filter(item => item.title.endsWith('did not hear the Warden'));
    should(unheard).have.length(1);
    should(unheard[0]?.text).containEql('The Warden has started it again');
    should(await w.typedTo('boss')).eql([]);
  });

  it('should tell the owner quietly when a top-level ferret was revived', async () => {
    // Arrange
    const w = world();

    // Act
    await w.sweep();

    // Assert
    should(w.ferrets.resumes).have.length(1);
    should(await w.notices()).have.length(1);
  });

  it('should ask the lead once, and tell the owner once, when the lead never answered', async () => {
    // Arrange
    const w = world({ autoResume: false, parent: {} });
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);

    // Act: the question sits for more than 30 minutes with no answer, and Conversation has no way to say whether it was read.
    await w.clock.advance(31 * 60_000);
    await w.pass(60_000);
    await w.sweep();
    await w.sweep();

    // Assert: the lead was asked once and never again; the owner hears through the one joint item, and no old notice
    should(await w.typedTo('boss')).have.length(1);
    should(await w.notices()).eql([]);
    should(await w.ownerItems()).have.length(1);
  });

  it('should tell the owner quietly, once, when the lead it asked has finished', async () => {
    // Arrange
    const w = world({ autoResume: false, parent: {} });
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);

    // Act: the lead finishes, and the same death is seen again.
    await w.ferrets.stop(ferretId('boss'), 'polite', 'done');
    await w.sweep();
    await w.pass(60_000);
    await w.sweep();
    await w.pass(60_000);

    // Assert
    should(await w.typedTo('boss')).have.length(1);
    should(await w.ownerItems()).have.length(1);
  });
});

describe('the memory of what was told', () => {
  it('should be kept beside the sweep’s memory and never read as part of it', async () => {
    // Arrange: the Warden started the ferret again, so the lead teller (in the sweep) tells the lead
    const w = world({ parent: {} });

    // Act
    await w.sweep();

    // Assert
    const told = (await new StateLeadTold(w.kernel.state).read()) as Record<string, { to: string; lead?: string }>;
    should(Object.keys(told)).eql([`dead:died:dead@${new Date(DIED_AT).toISOString()}`]);
    should(Object.values(told)[0]).containEql({ to: 'lead', lead: 'boss' });
  });

  it('should keep a stop the ladder asked in its own file, and nothing of it in the lead teller’s memory', async () => {
    // Arrange: nobody started the ferret again, so the death is a stop, and the ladder asks the lead
    const w = world({ autoResume: false, parent: {} });

    // Act
    await w.sweep();
    await w.pass(FIRST_QUESTION_MS);

    // Assert
    should((await new StateLeadTold(w.kernel.state).read()) ?? {}).eql({});
    const points = await w.points();
    should(points).have.length(1);
    should(points[0]?.asked.map(each => each.name)).eql(['boss']);
    should(points[0]?.stop.key).startWith('warden:died:dead:');
  });
});

describe('a ferret on a usage limit, read by the stop ladder', () => {
  const stateOf = async (w: ReturnType<typeof world>) =>
    (await w.points()).find(point => point.stop.key.startsWith('warden:died:dead:'))?.state;
  it('should keep a stop open while its ferret only stands still on a limit, and close it two looks after the limit is over', async () => {
    // Arrange: the ferret died, the ladder saw it stopped, then it is started again but its pane shows a usage limit (Ferrets says plain "working")
    const w = world({ autoResume: false, parent: {} });
    await w.sweep();
    await w.pass(10_000);
    should(await stateOf(w)).equal('open');
    w.ferrets.setState(ferretId('dead'), 'working');
    w.ferrets.setPaneLimits([
      { ferret: ferretId('dead'), notice: 'usage window', spend: false, retryAt: DIED_AT + 3_600_000 },
    ]);

    // Act: many looks while it is limited
    await w.pass(40_000);

    // Assert: a limited ferret is not going on, so nobody took the stop over
    should(await stateOf(w)).equal('open');

    // Act: the limit is over and the ferret runs
    w.ferrets.setPaneLimits([]);
    await w.pass(30_000);

    // Assert
    should(await stateOf(w)).equal('settled');
  });
});
