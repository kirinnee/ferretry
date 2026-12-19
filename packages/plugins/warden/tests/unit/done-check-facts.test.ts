import { describe, it } from 'bun:test';
import should from 'should';
import { doneTaskOf, doneFacts, liveHelpersOf, type DoneFactsDeps } from '../../daemon/done-check.ts';
import type { WardenFocusTask, WardenSessionView } from '../../daemon/lib/index.ts';
import { session } from './sweep-harness.ts';

const view = (id: string, parent?: string, status: 'running' | 'stopped' = 'running'): WardenSessionView => {
  const base = session({ id, status, state: { turnState: 'your-turn', turnStateAt: '2026-12-19T19:40:00.000Z' } });
  return { ...base, config: { ...base.config, teammate: `name-${id}`, ...(parent === undefined ? {} : { parent }) } };
};

const focus = (overrides: Record<string, unknown> = {}): WardenFocusTask =>
  ({
    task: {
      id: 'F7',
      laneId: 'review',
      links: { prs: [{ number: 12, state: 'merged' }], docs: ['https://example.test/review.md'] },
    },
    laneSet: { lanes: [{ id: 'review', category: 'review' }] },
    ...overrides,
  }) as unknown as WardenFocusTask;

describe('liveHelpersOf', () => {
  it('should count live ferrets started under it, however deep, and not the stopped ones', () => {
    // Arrange
    const fleet = [
      view('lead'),
      view('a', 'lead'),
      view('b', 'a'),
      view('c', 'a', 'stopped'),
      view('d', 'c'),
      view('other'),
    ];

    // Act / Assert
    should(liveHelpersOf('lead', fleet)).equal(3);
    should(liveHelpersOf('b', fleet)).equal(0);
    should(liveHelpersOf('other', fleet)).equal(0);
  });

  it('should end on a loop in the records', () => {
    // Arrange
    const fleet = [view('x', 'y'), view('y', 'x')];

    // Act / Assert
    should(liveHelpersOf('x', fleet)).equal(1);
  });
});

describe('doneTaskOf', () => {
  it('should read the lane category, each PR and whether a doc is linked', () => {
    // Act
    const task = doneTaskOf(focus());

    // Assert
    should(task).eql({
      id: 'F7',
      category: 'review',
      prs: [{ number: 12, state: 'merged' }],
      reviewLinked: true,
    });
  });

  it('should leave the category unknown when the board has no lane set, and say no review is linked without docs', () => {
    // Act
    const task = doneTaskOf(focus({ laneSet: null, task: { id: 'F8', laneId: 'x', links: { prs: [], docs: [] } } }));

    // Assert
    should(task).eql({ id: 'F8', category: undefined, prs: [], reviewLinked: false });
  });
});

describe('doneFacts', () => {
  const found = {
    state: 'idle',
    mode: 'auto',
    purpose: 'review',
  } as Record<string, unknown>;

  const deps = (
    overrides: {
      readonly found?: Record<string, unknown> | undefined;
      readonly prompt?: Record<string, unknown> | undefined;
      readonly launch?: string | undefined;
      readonly queue?: () => Promise<{ messages: unknown[] }>;
      readonly sends?: () => Promise<{ sends: Record<string, unknown>[]; nextCursor: string | null }>;
      readonly held?: () => Promise<string | undefined>;
      readonly focus?: () => Promise<WardenFocusTask | undefined>;
    } = {},
  ): DoneFactsDeps =>
    ({
      ferrets: {
        get: async () => ('found' in overrides ? overrides.found : found),
        prompt: async () => ('prompt' in overrides ? overrides.prompt : { turnState: 'your-turn' }),
      },
      conversation: {
        queue: overrides.queue ?? (async () => ({ messages: [] })),
        sends: overrides.sends ?? (async () => ({ sends: [], nextCursor: null })),
      },
      focusCard: overrides.focus ?? (async () => focus()),
      held: overrides.held ?? (async () => undefined),
      launch: async () => ('launch' in overrides ? overrides.launch : 'L3'),
    }) as unknown as DoneFactsDeps;

  const read = async (o: Parameters<typeof deps>[0] = {}, s = view('f1', 'lead')) =>
    await doneFacts(deps(o))(s, [s, view('lead')]);

  it('should read a reviewer idle at its prompt with its task, no helpers and nothing pending', async () => {
    // Act
    const facts = await read();

    // Assert
    should(facts).eql({
      sessionId: 'f1',
      name: 'name-f1',
      launch: 'L3',
      state: 'idle',
      mode: 'auto',
      reviewer: true,
      waiting: false,
      finished: false,
      idleSince: '2026-12-19T19:40:00.000Z',
      liveHelpers: 0,
      pending: 'none',
      held: undefined,
      task: { id: 'F7', category: 'review', prs: [{ number: 12, state: 'merged' }], reviewLinked: true },
    });
  });

  it('should carry a declared wait, declared long work and a done signal, and read a missing mode as interactive', async () => {
    // Act
    const facts = await read({
      found: {
        state: 'idle',
        waiting: { since: 'x' },
        working: { until: '2026-12-19T21:00:00.000Z' },
        finishedAt: '2026-12-19T19:00:00.000Z',
      },
    });

    // Assert
    should(facts).containDeep({
      mode: 'interactive',
      reviewer: false,
      waiting: true,
      workingUntil: '2026-12-19T21:00:00.000Z',
      finished: true,
    });
  });

  it('should answer nothing when the ferret, its prompt or its launch cannot be read', async () => {
    // Assert
    should(await read({ found: undefined })).be.undefined();
    should(await read({ prompt: undefined })).be.undefined();
    should(await read({ launch: undefined })).be.undefined();
  });

  const notAtPrompt: readonly (readonly [string, Record<string, unknown>])[] = [
    ['a question open', { turnState: 'needs-input' }],
    ['a permission request', { turnState: 'your-turn', permissionRequest: { id: 'p' } }],
    ['a dialog', { turnState: 'your-turn', dialog: { id: 'd' } }],
    ['a prompt', { turnState: 'your-turn', prompt: 'Continue?' }],
  ];
  for (const [name, prompt] of notAtPrompt) {
    it(`should say it is not at its prompt with ${name}`, async () => {
      // Act
      const facts = await read({ prompt });

      // Assert
      should(facts).not.have.property('idleSince');
    });
  }

  it('should say it is not at its prompt when it is working, or the fleet does not say when its turn ended', async () => {
    // Arrange
    const noStamp = { ...view('f1'), state: { status: 'running', turnState: 'your-turn' } } as WardenSessionView;
    const working = {
      ...view('f1'),
      state: { status: 'running', turnState: 'working', turnStateAt: 'x' },
    } as WardenSessionView;

    // Assert
    should(await read({}, noStamp)).not.have.property('idleSince');
    should(await read({}, working)).not.have.property('idleSince');
    should(await read({ found: { ...found, state: 'working' } })).not.have.property('idleSince');
  });

  it('should say a message is pending for a queued one, a send not yet delivered, a draft typed and not sent or a held one', async () => {
    // Assert
    should((await read({ queue: async () => ({ messages: [{ id: 'm' }] }) }))?.pending).equal('some');
    for (const send of [
      { fate: 'accepted' },
      { fate: 'queued' },
      { fate: 'delivered', typedNotSent: true },
      { fate: 'delivered', held: true },
    ])
      should((await read({ sends: async () => ({ sends: [send], nextCursor: null }) }))?.pending).equal('some');
    should((await read({ sends: async () => ({ sends: [{ fate: 'delivered' }], nextCursor: null }) }))?.pending).equal(
      'none',
    );
  });

  it('should say a pending message is unknown when Conversation cannot be read', async () => {
    // Assert
    should((await read({ queue: async () => Promise.reject(new Error('down')) }))?.pending).equal('unknown');
    should((await read({ sends: async () => Promise.reject(new Error('down')) }))?.pending).equal('unknown');
  });

  it('should give the hold reason, and a reason of its own when the hold cannot be read', async () => {
    // Assert
    should((await read({ held: async () => 'someone has a terminal of it open' }))?.held).equal(
      'someone has a terminal of it open',
    );
    should((await read({ held: async () => Promise.reject(new Error('down')) }))?.held).equal(
      'whether a person holds it could not be read',
    );
  });

  it('should have no task when there is none or it cannot be read', async () => {
    // Assert
    should((await read({ focus: async () => undefined }))?.task).be.undefined();
    should((await read({ focus: async () => Promise.reject(new Error('down')) }))?.task).be.undefined();
  });
});
