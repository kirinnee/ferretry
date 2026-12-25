import { describe, it } from 'bun:test';
import should from 'should';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { type DrivenAssist, type DrivenKeyNote, DrivenKeys, type ScreenState } from '../../daemon/lib/index.ts';
import { conversationStuckInbox, conversationStuckInput, drivenFerrets } from '../../daemon/stuck-ports.ts';

/**
 * Every key the two stuck ports press in a ferret the owner drives (owner, 24 Dec 2026): the screen proof first, ONE Enter per
 * message (claimed before the key, remembered across a restart), one Activity line with the reason; an autonomous ferret is
 * exactly as before. The conversation and the screen are fakes; what the real send path refuses is its own tests'.
 */

const owed = (sendId: string, over: Record<string, unknown> = {}) => ({
  v: 1,
  sendId,
  acceptedAt: '2026-12-24T12:00:00.000Z',
  acceptedTurn: 1,
  path: 'direct',
  message: 'secret words',
  attachmentIds: [],
  fate: 'unaccounted',
  typedNotSent: true,
  ...over,
});

const queued = (id: string, state = 'queued') => ({
  v: 1,
  id,
  sender: 'agent',
  text: 'waiting',
  attachmentIds: [],
  enqueuedAt: '2026-12-24T12:00:00.000Z',
  state,
  stateAt: '2026-12-24T12:00:00.000Z',
  revision: 1,
});

interface Rig {
  readonly conversation: ConversationApi;
  readonly presses: string[];
  sendReads: number;
  looks: number;
  press: unknown;
  throwOnPress: boolean;
  screen: ScreenState | 'throws';
  screenReads: number;
  readonly store: Record<string, readonly string[]>;
  readonly notes: DrivenKeyNote[];
  readonly records: string[];
  mode: 'auto' | 'interactive';
  ledger: unknown[];
  queue: unknown[];
}

const rig = (): Rig => {
  const state = {
    presses: [] as string[],
    sendReads: 0,
    looks: 0,
    press: { ok: true, value: 'submitted' } as unknown,
    throwOnPress: false,
    screen: 'idle' as ScreenState | 'throws',
    screenReads: 0,
    store: {} as Record<string, readonly string[]>,
    notes: [] as DrivenKeyNote[],
    records: [] as string[],
    mode: 'interactive' as 'auto' | 'interactive',
    ledger: [owed('send-1')] as unknown[],
    queue: [queued('m-1')] as unknown[],
  };
  const conversation = {
    sends: async () => {
      state.sendReads++;
      return { sends: state.ledger };
    },
    queue: async () => ({ messages: state.queue }),
    resubmitStuck: async (_ferret: string, _caller: unknown, sendId: string) => {
      state.presses.push(sendId);
      if (state.throwOnPress) throw new Error('send path down');
      return state.press;
    },
    deliveryLook: async () => {
      state.looks++;
    },
  } as unknown as ConversationApi;
  return Object.assign(state, { conversation }) as unknown as Rig;
};

const assistOf = (on: Rig): DrivenAssist => ({
  screen: async () => {
    on.screenReads++;
    if (on.screen === 'throws') throw new Error('pane gone');
    return on.screen;
  },
  memory: {
    read: async () => ({ ...on.store }),
    write: async members => {
      for (const key of Object.keys(on.store)) delete on.store[key];
      Object.assign(on.store, members);
    },
  },
  note: note => {
    on.notes.push(note);
  },
  record: type => {
    on.records.push(type);
  },
});

const noList = { add: async () => undefined, remove: async () => undefined };
const log = { record: () => undefined };

/** A fresh pair of ports over the same rig: a "daemon restart" is a second call, the memory being the rig's. */
const ports = (on: Rig) => {
  const ferrets = {
    markStalled: async () => true,
    keys: new DrivenKeys(
      () => assistOf(on),
      async () => on.mode,
    ),
  };
  return {
    input: conversationStuckInput(on.conversation, noList, log, ferrets),
    inbox: conversationStuckInbox(on.conversation, noList, ferrets),
  };
};

describe('own unsent text in a ferret the owner drives', () => {
  it('should press Enter ONCE on an idle screen, say why in one Activity line, and never press that message again, a restart included', async () => {
    // Arrange
    const on = rig();

    // Act
    const found = await ports(on).input.sends('f');
    const first = await ports(on).input.resubmit('f', 'send-1');
    on.press = { ok: true, value: 'holding' };
    const again = await ports(on).input.resubmit('f', 'send-1');

    // Assert
    should(found.map(send => send.sendId)).eql(['send-1']);
    should([first, again]).eql(['submitted', 'submitted']);
    should(on.presses).eql(['send-1']);
    should(on.notes).have.length(1);
    should(on.notes[0]).match({ sessionId: 'f', outcome: 'done' });
    should(on.notes[0]?.reason).match(/exactly that text.*still owed.*nobody had the screen/u);
  });

  it('should flag nothing and press nothing while somebody has the terminal open or is typing, and say nothing', async () => {
    // Arrange
    const on = rig();

    // Act
    const results = [];
    for (const screen of ['held', 'typing'] as const) {
      on.screen = screen;
      results.push(await ports(on).input.sends('f'));
    }

    // Assert
    should(results).eql([[], []]);
    should(on.presses).eql([]);
    should(on.notes).eql([]);
    should(on.records).eql([]);
    should(on.store).eql({});
  });

  it('should press nothing on a screen that cannot be read, and say so once however often it is looked at', async () => {
    // Arrange
    const on = rig();
    on.screen = 'unknown';

    // Act
    const first = await ports(on).input.sends('f');
    const second = await ports(on).input.sends('f');
    on.screen = 'throws';
    const third = await ports(on).input.sends('f');

    // Assert
    should([first, second, third]).eql([[], [], []]);
    should(on.records).eql(['fleet.warden_driven_unreadable']);
    should(on.presses).eql([]);
  });

  it('should read the screen only when a send of ours is typed in the box', async () => {
    // Arrange
    const on = rig();
    on.ledger = [owed('send-1', { typedNotSent: false })];

    // Act
    const found = await ports(on).input.sends('f');

    // Assert
    should(found).have.length(1);
    should(on.screenReads).equal(0);
  });

  it('should press nothing when the screen turned held between the look and the key, and keep the claim unwritten', async () => {
    // Arrange
    const on = rig();
    on.screen = 'held';

    // Act
    const result = await ports(on).input.resubmit('f', 'send-1');

    // Assert
    should(result).equal('refused');
    should(on.presses).eql([]);
    should(on.store).eql({});
    should(on.notes).eql([]);
  });

  it('should record a refusal of the send path (other text in the box, ours plus one letter) as the one key that message gets', async () => {
    // Arrange
    const on = rig();
    on.press = { ok: true, value: 'refused' };

    // Act
    const first = await ports(on).input.resubmit('f', 'send-1');
    const second = await ports(on).input.resubmit('f', 'send-1');

    // Assert
    should([first, second]).eql(['refused', 'refused']);
    should(on.presses).eql(['send-1']);
    should(on.notes[0]).match({ outcome: 'held' });
  });

  it('should settle a key whose press throws as refused, and still press nothing twice', async () => {
    // Arrange
    const on = rig();
    on.throwOnPress = true;

    // Act
    const first = await ports(on).input.resubmit('f', 'send-1');
    const second = await ports(on).input.resubmit('f', 'send-1');

    // Assert
    should([first, second]).eql(['refused', 'refused']);
    should(on.presses).eql(['send-1']);
  });

  it('should answer "pressed and did not take" for a key whose claim was written and never settled (the daemon died between)', async () => {
    // Arrange
    const on = rig();
    on.store.f = ['key:send-1=pending'];

    // Act
    const result = await ports(on).input.resubmit('f', 'send-1');

    // Assert
    should(result).equal('holding');
    should(on.presses).eql([]);
  });

  it('should count a press that did not take as a failed key', async () => {
    // Arrange
    const on = rig();
    on.press = { ok: true, value: 'holding' };

    // Act
    await ports(on).input.resubmit('f', 'send-1');

    // Assert
    should(on.notes[0]).match({ outcome: 'failed' });
  });
});

describe('an autonomous ferret, exactly as before', () => {
  it('should read no screen, write no claim and leave no Activity line, for the ledger and for the key', async () => {
    // Arrange
    const on = rig();
    on.mode = 'auto';
    on.screen = 'held';

    // Act
    const found = await ports(on).input.sends('f');
    const first = await ports(on).input.resubmit('f', 'send-1');
    const second = await ports(on).input.resubmit('f', 'send-1');
    const kept = await ports(on).inbox.queue('f');

    // Assert
    should(found).have.length(1);
    should([first, second]).eql(['submitted', 'submitted']);
    should(on.presses).eql(['send-1', 'send-1']);
    should(kept).have.length(1);
    should(on.screenReads).equal(0);
    should(on.store).eql({});
    should(on.notes).eql([]);
  });

  it('should press with no gate at all when no gate is wired', async () => {
    // Arrange
    const on = rig();

    // Act
    const result = await conversationStuckInput(on.conversation, noList, log).resubmit('f', 'send-1');

    // Assert
    should(result).equal('submitted');
  });
});

describe('a stuck queue in a ferret the owner drives', () => {
  it('should read the queue only while the screen reads idle: otherwise the read fails, which the sweep reads as "not read"', async () => {
    // Arrange
    const on = rig();

    // Act
    const idle = await ports(on).inbox.queue('f');
    const failures: string[] = [];
    for (const screen of ['held', 'typing', 'unknown'] as const) {
      on.screen = screen;
      await ports(on)
        .inbox.queue('f')
        .catch(error => failures.push(String(error.message)));
    }

    // Assert
    should(idle).have.length(1);
    should(failures).have.length(3);
    should(on.records).eql(['fleet.warden_driven_unreadable']);
  });

  it('should not read a screen for a queue with nothing waiting', async () => {
    // Arrange
    const on = rig();
    on.queue = [queued('m-1', 'delivered')];

    // Act
    const messages = await ports(on).inbox.queue('f');

    // Assert
    should(messages).have.length(1);
    should(on.screenReads).equal(0);
  });

  it('should finish its own draft with ONE Enter, remember it, and never press that message again', async () => {
    // Arrange
    const on = rig();

    // Act
    const first = await ports(on).inbox.finishOwnDraft('f');
    const second = await ports(on).inbox.finishOwnDraft('f');

    // Assert
    should([first, second]).eql(['clear', 'clear']);
    should(on.presses).eql(['send-1']);
    should(on.notes).have.length(1);
    should(on.notes[0]?.reason).match(/queue waited behind it/u);
  });

  it('should press nothing on a held screen, and press at most one Enter for a message the input check already pressed', async () => {
    // Arrange
    const on = rig();
    on.screen = 'held';
    const held = await ports(on).inbox.finishOwnDraft('f');
    on.screen = 'idle';

    // Act
    await ports(on).input.resubmit('f', 'send-1');
    on.press = { ok: true, value: 'holding' };
    const queued = await ports(on).inbox.finishOwnDraft('f');

    // Assert
    should(held).equal('stuck');
    should(queued).equal('clear');
    should(on.presses).eql(['send-1']);
  });

  it('should look again for a lost message only while the screen reads idle, and always for an autonomous ferret', async () => {
    // Arrange
    const on = rig();
    on.screen = 'held';

    // Act
    await ports(on).inbox.trackerLook('f');
    const whileHeld = on.sendReads;
    on.screen = 'idle';
    await ports(on).inbox.trackerLook('f');
    const whileIdle = on.sendReads;
    on.mode = 'auto';
    on.screen = 'held';
    await ports(on).inbox.trackerLook('f');

    // Assert
    should([whileHeld, whileIdle, on.sendReads]).eql([0, 1, 2]);
  });
});

describe('the helper the sweep’s wiring hands in', () => {
  it('should pass the stalled mark on, read the mode from Ferrets, and look the proof up only when a key is made', async () => {
    // Arrange
    const marks: boolean[] = [];
    const late: { driven?: DrivenAssist } = {};
    const handed = drivenFerrets(
      {
        markStalled: async (_ferret, stalled) => {
          marks.push(stalled);
          return true;
        },
        get: async () => ({ mode: 'interactive' }) as never,
      },
      late,
    );
    const absent = drivenFerrets({ get: async () => undefined }, late);

    // Act
    await handed.markStalled?.('f' as never, true);
    const without = await absent.markStalled?.('f' as never, true);
    const driven = await handed.keys?.isDriven('f');
    const waiting = await handed.keys?.gate('own-unsent-text', 'f', 'send-1');
    const on = rig();
    late.driven = assistOf(on);
    const going = await handed.keys?.gate('own-unsent-text', 'f', 'send-1');

    // Assert
    should(marks).eql([true]);
    should(without).equal(false);
    should(driven).equal(true);
    should([waiting, going]).eql(['wait', 'go']);
  });
});
