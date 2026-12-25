import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretHarness, FerretsApi } from '@ferretry/core-ferrets/contract';
import { ferretScreenState, type ScreenFactsRead, unreadOf } from '../../daemon/screen-state.ts';

/** A screen that reads `unknown` or `held` says which of the five facts decided it (leyla's walk, 24 Dec 2026: a safe command was never answered). */

const harnessOf = (observe: unknown) =>
  ({ harness: async () => ({ observe }) as unknown as FerretHarness }) as unknown as Pick<FerretsApi, 'harness'>;

const clear = {
  accountsHold: () => false as boolean | undefined,
  viewers: async () => 0 as number | undefined,
  ownPane: async () => 0 as number | undefined,
  pages: async () => 0 as number | undefined,
};

const lookAt = async (
  ferrets: Pick<FerretsApi, 'harness'>,
  readers: Parameters<typeof ferretScreenState>[1] = clear,
): Promise<{ readonly state: string; readonly facts: ScreenFactsRead | undefined }> => {
  let facts: ScreenFactsRead | undefined;
  const state = await ferretScreenState(ferrets, readers, undefined, (_id, _state, read) => {
    facts = read;
  })('f1');
  return { state, facts };
};

describe('what a look at a driven ferret’s screen says it read', () => {
  it('should hand over all five facts, and `none` unread, when the screen reads idle', async () => {
    // Act
    const seen = await lookAt(harnessOf(async () => ({ ok: true, value: { typing: false } })));

    // Assert
    should(seen.state).equal('idle');
    should(seen.facts).eql({
      accountsHold: 'false',
      sideTerminals: '0',
      ownPane: '0',
      browserPages: '0',
      typing: 'false',
    });
    should(unreadOf(seen.facts as ScreenFactsRead)).equal('none');
  });

  it('should name the ONE fact that made it unknown: the runner has no pane look at all', async () => {
    // Act
    const noObserve = await lookAt({ harness: async () => ({}) as unknown as FerretHarness } as never);
    const refused = await lookAt(harnessOf(async () => ({ ok: false })));
    const none = await lookAt({} as never);

    // Assert
    for (const seen of [noObserve, refused, none]) {
      should(seen.state).equal('unknown');
      should(unreadOf(seen.facts as ScreenFactsRead)).equal('typing');
    }
  });

  it('should name every fact that could not be read, and say held (not unknown) for an own pane it could not read', async () => {
    // Act
    const blind = await lookAt(
      harnessOf(async () => ({ ok: true, value: { typing: false } })),
      {
        accountsHold: () => undefined,
        viewers: async () => undefined,
        ownPane: async () => {
          throw new Error('terminals down');
        },
        pages: async () => undefined,
      },
    );

    // Assert
    should(blind.state).equal('held');
    should(unreadOf(blind.facts as ScreenFactsRead)).equal('accountsHold,sideTerminals,ownPane,browserPages');
  });

  it('should look without a listener too', async () => {
    // Act
    const state = await ferretScreenState(
      harnessOf(async () => ({ ok: true, value: { typing: false } })),
      clear,
    )('f1');

    // Assert
    should(state).equal('idle');
  });
});

describe('answering a safe command question: a side terminal is another pane, not a person at this one', () => {
  const quiet = harnessOf(async () => ({ ok: true, value: { typing: false } }));
  const typingNow = harnessOf(async () => ({ ok: true, value: { typing: true } }));
  const side = (overrides: Partial<typeof clear> = {}) => ({ ...clear, viewers: async () => 2, ...overrides });
  const answering = { sideTerminalsHold: false } as const;

  it('should read idle with a side terminal open, shown or not, while the own pane is free', async () => {
    // Act
    const state = await ferretScreenState(quiet, side())('f1', answering);

    // Assert
    should(state).equal('idle');
  });
  it('should still be held with the own pane open, and typing when a person types', async () => {
    // Act
    const watched = await ferretScreenState(quiet, side({ ownPane: async () => 1 }))('f1', answering);
    const typed = await ferretScreenState(typingNow, side())('f1', answering);

    // Assert
    should(watched).equal('held');
    should(typed).equal('typing');
  });
  it('should still read typing for the quiet time after a key a look saw', async () => {
    // Arrange
    let now = 1_000_000;
    let typing = true;
    const read = ferretScreenState(
      harnessOf(async () => ({ ok: true, value: { typing } })),
      side(),
      () => now,
    );

    // Act
    const first = await read('f1', answering);
    typing = false;
    now += 20_000;
    const soon = await read('f1', answering);
    now += 60_000;
    const later = await read('f1', answering);

    // Assert
    should([first, soon, later]).eql(['typing', 'typing', 'idle']);
  });
  it('should not be idle when the side terminals could not be read, and still hold on any other fact', async () => {
    // Act
    const unread = await ferretScreenState(quiet, side({ viewers: async () => undefined }))('f1', answering);
    const accounts = await ferretScreenState(quiet, side({ accountsHold: () => true }))('f1', answering);
    const pages = await ferretScreenState(quiet, side({ pages: async () => 1 }))('f1', answering);

    // Assert
    should([unread, accounts, pages]).eql(['unknown', 'held', 'held']);
  });
  it('should keep a side terminal as a hold for every other act (a stop, a move, Escape, a nudge): no option asked', async () => {
    // Act
    const state = await ferretScreenState(quiet, side())('f1');

    // Assert
    should(state).equal('held');
  });
});
