import { describe, it } from 'bun:test';
import should from 'should';
import { type DrivenAssist, type DrivenKeyNote, DrivenKeys, type ScreenState } from '../../daemon/lib/index.ts';

/** What a key in a ferret the owner drives needs first: the screen proof, one key per message, one Activity line. */

interface Rig {
  readonly assist: DrivenAssist;
  readonly store: Record<string, readonly string[]>;
  readonly notes: DrivenKeyNote[];
  readonly records: Array<[string, Record<string, string>]>;
  screens: ScreenState | 'throws';
  reads: number;
}

const rig = (): Rig => {
  const state: Rig = {
    store: {},
    notes: [],
    records: [],
    screens: 'idle',
    reads: 0,
    assist: undefined as unknown as DrivenAssist,
  };
  const assist: DrivenAssist = {
    screen: async () => {
      state.reads++;
      if (state.screens === 'throws') throw new Error('pane gone');
      return state.screens;
    },
    memory: {
      read: async () => ({ ...state.store }),
      write: async members => {
        for (const key of Object.keys(state.store)) delete state.store[key];
        Object.assign(state.store, members);
      },
    },
    note: note => {
      state.notes.push(note);
    },
    record: (type, data) => {
      state.records.push([type, { ...data }]);
    },
  };
  return Object.assign(state, { assist });
};

const keysOf = (on: Rig | undefined, mode: 'auto' | 'interactive' | undefined = 'interactive') =>
  new DrivenKeys(
    () => on?.assist,
    async () => mode,
  );

describe('who is driven', () => {
  it('should read only a ferret known to be autonomous as autonomous, and a mode that cannot be read as the owner’s', async () => {
    // Assert
    should(await keysOf(rig(), 'auto').isDriven('f')).equal(false);
    should(await keysOf(rig(), 'interactive').isDriven('f')).equal(true);
    should(await keysOf(rig(), undefined).isDriven('f')).equal(true);
    should(
      await new DrivenKeys(
        () => undefined,
        async () => {
          throw new Error('registry down');
        },
      ).isDriven('f'),
    ).equal(true);
  });
});

describe('the screen proof before a key', () => {
  it('should go only when the screen reads idle', async () => {
    // Arrange
    const on = rig();

    // Assert
    should(await keysOf(on).gate('own-unsent-text', 'f', 'send-1')).equal('go');
  });

  it('should wait, and say nothing, while a person holds the screen or types', async () => {
    // Arrange
    const on = rig();

    // Act
    const results: string[] = [];
    for (const screen of ['held', 'typing'] as const) {
      on.screens = screen;
      results.push(await keysOf(on).gate('own-unsent-text', 'f', 'send-1'));
    }

    // Assert
    should(results).eql(['wait', 'wait']);
    should(on.records).eql([]);
    should(on.store).eql({});
  });

  it('should press nothing on a screen that cannot be read, and say so ONCE per episode', async () => {
    // Arrange
    const on = rig();
    const keys = keysOf(on);

    // Act
    on.screens = 'unknown';
    const first = await keys.gate('own-unsent-text', 'f', 'send-1');
    const second = await keys.gate('own-unsent-text', 'f', 'send-1');
    on.screens = 'throws';
    const third = await keys.gate('own-unsent-text', 'f', 'send-1');
    const next = await keys.gate('own-unsent-text', 'f', 'send-2');

    // Assert
    should([first, second, third, next]).eql(['unreadable', 'unreadable', 'unreadable', 'unreadable']);
    should(on.records.map(([type, data]) => `${type}:${data.episode}`)).eql([
      'fleet.warden_driven_unreadable:send-1',
      'fleet.warden_driven_unreadable:send-2',
    ]);
  });

  it('should press nothing when no proof is wired at all', async () => {
    // Assert
    should(await keysOf(undefined).gate('own-unsent-text', 'f', 'send-1')).equal('wait');
  });
});

describe('one key per message', () => {
  it('should write the claim BEFORE the key and answer the recorded outcome to every later ask, a restart included', async () => {
    // Arrange
    const on = rig();
    const keys = keysOf(on);

    // Act
    const before = await keys.prior('f', 'send-1');
    await keys.claim('f', 'send-1');
    const whilePending = await keys.prior('f', 'send-1');
    await keys.settle('f', 'send-1', 'holding');
    const afterRestart = await keysOf(on).prior('f', 'send-1');

    // Assert
    should(before).be.undefined();
    should(whilePending).equal('pending');
    should(afterRestart).equal('holding');
    should(await keys.prior('f', 'send-2')).be.undefined();
  });

  it('should keep only the newest twenty tokens of one ferret', async () => {
    // Arrange
    const on = rig();
    const keys = keysOf(on);

    // Act
    for (let index = 0; index < 25; index++) await keys.claim('f', `send-${index}`);

    // Assert
    should(on.store.f).have.length(20);
    should(await keys.prior('f', 'send-0')).be.undefined();
    should(await keys.prior('f', 'send-24')).equal('pending');
  });

  it('should refuse a key when no memory is wired, and settle nothing', async () => {
    // Arrange
    const keys = keysOf(undefined);

    // Assert
    should(await keys.prior('f', 'send-1')).equal('refused');
    await keys.claim('f', 'send-1');
    await keys.settle('f', 'send-1', 'submitted');
  });
});

describe('the line of one key', () => {
  it('should leave one journal record and one Activity line with the reason', () => {
    // Arrange
    const on = rig();
    const note: DrivenKeyNote = { sessionId: 'f', outcome: 'done', detail: 'Pressed Enter once', reason: 'because' };

    // Act
    keysOf(on).noted(note, 'own-unsent-text');
    keysOf(undefined).noted(note, 'own-unsent-text');

    // Assert
    should(on.notes).eql([note]);
    should(on.records).eql([
      ['fleet.warden_driven_key', { sessionId: 'f', check: 'own-unsent-text', outcome: 'done' }],
    ]);
  });
});

describe('the stored lists (dominik’s read of 24 Dec 2026)', () => {
  it('should lose no token when three holders of the same lists write at the same moment', async () => {
    // Arrange: a memory whose read is slow, so a write from a stale read WOULD lose the other holders' tokens
    const on = rig();
    const slow = on.assist.memory;
    const assist: DrivenAssist = {
      ...on.assist,
      memory: {
        read: async () => {
          const copy = await slow.read();
          await new Promise(resolve => setTimeout(resolve, 5));
          return copy;
        },
        write: members => slow.write(members),
      },
    };
    const holders = ['moves', 'input', 'queue'].map(
      () =>
        new DrivenKeys(
          () => assist,
          async () => 'interactive' as const,
        ),
    );

    // Act
    await Promise.all(holders.map((keys, index) => keys.claim('f', `send-${index}`)));

    // Assert
    should(await Promise.all([0, 1, 2].map(index => holders[0]?.prior('f', `send-${index}`)))).eql([
      'pending',
      'pending',
      'pending',
    ]);
  });

  it('should keep a key token when many said and wait tokens come after it, and drop the oldest key tokens last', async () => {
    // Arrange
    const on = rig();
    on.screens = 'unknown';
    const keys = keysOf(on);
    await keys.claim('f', 'send-1');

    // Act
    for (let index = 0; index < 30; index++) await keys.gate('own-unsent-text', 'f', `ep-${index}`);

    // Assert
    should(await keys.prior('f', 'send-1')).equal('pending');
    should(on.store.f).have.length(20);
  });
});
