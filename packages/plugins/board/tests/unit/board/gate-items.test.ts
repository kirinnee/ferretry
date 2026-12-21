import { describe, it } from 'bun:test';
import { PrLinkSchema, type Task, type TaskActionRequest, type TaskId } from '../../../contract/index.ts';
import should from 'should';
import {
  type BoardCaller,
  BoardError,
  BoardService,
  BoardUnavailableError,
  type TaskObligations,
  type GateAnswer,
  type GateAskDraft,
  type GateBoard,
  type GateTask,
  GateItems,
  PASS_CHUNK,
  type OpenTaskAskEntry,
  stageGateLanes,
} from '../../../daemon/lib/board/index.ts';
import { writeStamp } from '../../../daemon/lib/board/working-index.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import { boardTask, MemoryBoardStore, NOW, world } from './support.ts';

/**
 * TASK ASKS (docs/board.md § Tasks show progress; their asks ride Asks, source `task`, #1552): a task entering a gate has
 * ONE obligation raised through Asks, leaving withdraws it, and only the owner's answer moves the task — first, through
 * the board, as the owner — and each answer is applied once, by its answer id. The real Board service runs over a
 * fake `TaskObligations`.
 */

const OWNER: BoardCaller = { kind: 'owner' };

/**
 * Asks' writes for one ferret, as its agenda service runs them (`KeyedSerialQueue`): one at a time, each starting only
 * once the one before it settled, and never re-entered — work queued from inside a turn waits for that turn to end.
 * Asks calls a source's `apply` INSIDE the turn that then records the answer, and its `close` and `raise` take a
 * turn of their own: this is the lock the integration fake lacks.
 */
class AsksTurns {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(ferret: string, work: () => Promise<T>): Promise<T> {
    const next = (this.tails.get(ferret) ?? Promise.resolve()).then(work, work);
    this.tails.set(
      ferret,
      next.catch(() => undefined),
    );
    return await next;
  }
}

/** Asks' `task` source in memory: idempotent by entry, with the ledger id the real one would give. */
class Obligations implements TaskObligations {
  readonly raised: GateAskDraft[] = [];
  private readonly state = new Map<string, 'open' | 'answered' | 'withdrawn'>();
  private readonly ledger = new Map<string, OpenTaskAskEntry>();
  failing = false;
  openFails = false;
  withdrawFails = false;

  /** With `turns`, every raise and close takes the ferret's turn, as Asks' own do. */
  constructor(private readonly turns?: AsksTurns) {}

  private async turn<T>(ferret: string, work: () => Promise<T>): Promise<T> {
    return this.turns === undefined ? await work() : await this.turns.run(ferret, work);
  }

  ferretOf(entry: string): string {
    return this.ledger.get(entry)?.ferret ?? '';
  }

  async raise(draft: GateAskDraft): Promise<boolean> {
    if (this.failing) throw new Error('Asks is unwritable');
    return await this.turn(draft.input.from as string, async () => {
      const entry = draft.entry;
      if (this.state.has(entry)) return false;
      this.state.set(entry, 'open');
      this.raised.push(draft);
      const taskId = (draft.input.about as { ref: TaskId }).ref;
      this.ledger.set(entry, {
        entry,
        ask: `A${String(this.raised.length)}`,
        ferret: draft.input.from as string,
        cardId: taskId,
      });
      return true;
    });
  }

  /** Asked again after the owner's answer could not be applied: a fresh ask for an answered entry, none while one waits. */
  readonly askedAgain: GateAskDraft[] = [];
  async askAgain(draft: GateAskDraft): Promise<boolean> {
    if (this.state.get(draft.entry) === 'open') return false;
    this.askedAgain.push(draft);
    return true;
  }

  async withdraw(entry: string): Promise<void> {
    if (this.withdrawFails) throw new Error('Asks cannot withdraw');
    await this.turn(this.ferretOf(entry), async () => {
      if (this.state.get(entry) === 'open') this.state.set(entry, 'withdrawn');
    });
  }

  stateOf(entry: string): 'open' | 'answered' | 'withdrawn' | undefined {
    return this.state.get(entry);
  }

  async open(taskId?: TaskId): Promise<readonly OpenTaskAskEntry[]> {
    if (this.openFails && taskId === undefined) throw new Error('Asks cannot list');
    if (taskId !== undefined) this.scans.perCard += 1;
    return [...this.ledger.values()].filter(
      each => this.state.get(each.entry) === 'open' && (taskId === undefined || each.cardId === taskId),
    );
  }

  async answered(taskId: TaskId): Promise<ReadonlySet<string>> {
    this.scans.perCard += 1;
    return new Set(
      [...this.ledger.values()]
        .filter(e => e.cardId === taskId && this.state.get(e.entry) === 'answered')
        .map(e => e.entry),
    );
  }

  /** Whole-board scans a pass made (`openAll` and `answeredAll`), against the per-card reads it must not make. */
  scans = { all: 0, perCard: 0 };

  async openAll(): Promise<ReadonlyMap<TaskId, readonly OpenTaskAskEntry[]>> {
    this.scans.all += 1;
    const byTask = new Map<TaskId, OpenTaskAskEntry[]>();
    for (const each of await this.open()) byTask.set(each.cardId, [...(byTask.get(each.cardId) ?? []), each]);
    return byTask;
  }

  async answeredAll(): Promise<ReadonlyMap<TaskId, ReadonlySet<string>>> {
    this.scans.all += 1;
    const byTask = new Map<TaskId, Set<string>>();
    for (const each of this.ledger.values())
      if (this.state.get(each.entry) === 'answered')
        byTask.set(each.cardId, (byTask.get(each.cardId) ?? new Set<string>()).add(each.entry));
    return byTask;
  }

  /** Asks marks the entry answered once the Board has applied the answer. */
  markAnswered(entry: string): void {
    this.state.set(entry, 'answered');
  }

  openEntries(): readonly string[] {
    return [...this.ledger.values()].filter(e => this.state.get(e.entry) === 'open').map(e => e.entry);
  }
}

const external = (overrides: Partial<Task> = {}): Task => {
  const laneId = overrides.laneId ?? 'implement';
  return boardTask({
    owner: 'child',
    assignee: 'grandchild',
    createdBy: { kind: 'ferret', name: 'child', ferret: 'child' },
    ask: { text: 'make the gates ask me', source: 'owner' },
    summary: 'Gates raise one ask',
    howToTest: '1. Open the Inbox\n2. Answer the task',
    history: [{ seq: 1, at: NOW, actor: { kind: 'ferret', name: 'child', ferret: 'child' }, type: 'created', laneId }],
    ...overrides,
    laneId,
  });
};

const fixture = (
  tasks: readonly Task[],
  options: {
    readonly noCarrier?: boolean;
    readonly turns?: AsksTurns;
    readonly toldFails?: boolean;
    readonly carryFails?: boolean;
    readonly actFails?: (request: TaskActionRequest) => boolean;
    /** What a failing `act` throws (the board's own verdict, a lost race, or a failure of the store); the board's own verdict when omitted. */
    readonly actError?: Error;
    /** The board COMMITS the act and then throws (the store went away right after): the caller cannot tell whether it wrote. */
    readonly throwsAfterCommit?: (request: TaskActionRequest) => boolean;
    readonly yieldToLoop?: () => Promise<void>;
    /** The real section lock, where a test needs one: `world`'s own lets everyone in. */
    readonly serial?: KeyedSerial;
    /** Holds each raise, so a test can look while one is in flight. */
    readonly beforeRaise?: () => Promise<void>;
  } = {},
) => {
  const store = new MemoryBoardStore(tasks);
  const obligations = new Obligations(options.turns);
  const warnings: string[] = [];
  const told: { readonly card: string; readonly message: string; readonly key: string }[] = [];
  let gates: GateItems | undefined;
  const service = new BoardService(
    world({
      store,
      gates: { written: async id => await gates?.written(id) },
      ...(options.serial === undefined ? {} : { serial: options.serial }),
      attachments: {
        describe: async (_ferret, ids) => ids.map(id => ({ id, filename: 'shot.png', mime: 'image/png' })),
      },
    }),
  );
  const read = async (id: TaskId): Promise<GateTask | undefined> => {
    const stored = store.cards.get(id);
    if (stored === undefined) return undefined;
    const response = await service.card(id);
    return {
      task: stored,
      laneSet: response.laneSet,
      audience: await service.audienceOf(stored),
      blockedBy: response.card.blockedBy,
      building: 0,
    };
  };
  const boardCalls = { card: 0 };
  /** Every act the gates made, with the request id it carried. */
  const acts: { readonly request: TaskActionRequest; readonly requestId: string | undefined }[] = [];
  const board: GateBoard = {
    card: async id => {
      boardCalls.card += 1;
      return await read(id);
    },
    cards: async () =>
      (await Promise.all([...store.cards.keys()].map(read))).flatMap(each => (each === undefined ? [] : [each])),
    act: async (id, request, caller, expect, requestId) => {
      if (options.actFails?.(request) === true)
        throw options.actError ?? new BoardError('invalid', 'the board refused');
      acts.push({ request, requestId });
      await service.act(id, request, caller, expect, requestId);
      if (options.throwsAfterCommit?.(request) === true) throw new BoardUnavailableError('the store went away');
    },
    answered: async (caller, requestId) => await store.requested(writeStamp(caller, requestId, null).caller, requestId),
    closeNothingToTry: async (id, expect, reason) => await service.closeWhereNothingToTry(id, expect, reason),
  };
  if (options.beforeRaise !== undefined) {
    const raise = obligations.raise.bind(obligations);
    const before = options.beforeRaise;
    obligations.raise = async draft => {
      await before();
      return await raise(draft);
    };
  }
  gates = new GateItems({
    obligations,
    board,
    lanes: stageGateLanes,
    words: {
      told: async (task, message, key) => {
        if (options.toldFails === true) throw new Error('the ferret cannot be told');
        told.push({ card: task.id, message, key });
      },
    },
    homes: { of: async ferret => ferret },
    ...(options.yieldToLoop === undefined ? {} : { yieldToLoop: options.yieldToLoop }),
    ...(options.noCarrier === true
      ? {}
      : {
          files: {
            carry: async (_from: string, _to: string, ids: readonly string[]) => {
              if (options.carryFails === true) throw new Error('the file is gone');
              return ids;
            },
          },
        }),
    diagnostics: { warn: message => warnings.push(message) },
  });
  const answer = async (entry: string, overrides: Partial<GateAnswer> = {}) => {
    const outcome = await (gates as GateItems).answer({
      answerId: `ans-${entry}-${String(Math.random())}`,
      ask: { ferret: 'grandchild', id: 'A1' },
      entry,
      human: true,
      caller: OWNER,
      ...overrides,
    });
    if (outcome.handled && 'applied' in outcome) {
      obligations.markAnswered(entry);
      await (gates as GateItems).recorded(entry);
    }
    return outcome;
  };
  return {
    store,
    service,
    obligations,
    boardCalls,
    acts,
    warnings,
    told,
    answer,
    gates: gates as GateItems,
    stored: (id = 'F1') => store.cards.get(id) as Task,
  };
};

/** A task at To test: its obligation raised, and the entry's reference. */
const atTest = async (tasks: readonly Task[] = [external()]) => {
  const world_ = fixture(tasks);
  await world_.service.trigger('F1', 'release.running');
  const [open] = await world_.obligations.open('F1');
  if (open === undefined) throw new Error('expected an obligation at To test');
  return { world: world_, entry: open.entry };
};

describe('a card at a gate has one obligation through Asks, never an ask of its own', () => {
  it('should raise one `card` obligation named gate:<card>:<lane>:<entry> when the card reaches To test', async () => {
    // Arrange / Act
    const { world: w, entry } = await atTest();

    // Assert
    should(entry).match(/^gate:F1:tested:\d+$/u);
    should(w.obligations.raised).have.length(1);
    const [draft] = w.obligations.raised;
    should(draft?.input.about).eql({ kind: 'task', ref: 'F1' });
    should(draft?.input.kind).equal('choice');
    should((draft?.input.options ?? []).map(option => option.label)).containEql('Done');
    should(String(draft?.input.context)).containEql('1. Open the Inbox');
  });

  it('should raise nothing more for a card whose ask is already open: the entry is the idempotency key', async () => {
    const { world: w } = await atTest();

    await w.gates.written('F1');
    await w.gates.written('F1');

    should(w.obligations.raised).have.length(1);
  });

  it('should read Asks twice for a pass over 100 gate cards, not twice per card', async () => {
    const tasks = Array.from({ length: 100 }, (_, i) => external({ id: `F${i + 1}` }));
    const w = fixture(tasks);
    for (const each of tasks) await w.service.trigger(each.id, 'release.running');
    should(w.obligations.openEntries()).have.length(100);
    w.obligations.scans.all = 0;
    w.obligations.scans.perCard = 0;

    const raised = await w.gates.sweep();

    should(raised).equal(0);
    should(w.obligations.scans.all).equal(2);
    should(w.obligations.scans.perCard).equal(0);
    should(w.obligations.openEntries()).have.length(100);
  });

  it('should read no agenda at all while no card sits at a gate', async () => {
    const tasks = Array.from({ length: 100 }, (_, i) => external({ id: `F${i + 1}` }));
    const w = fixture(tasks);

    const raised = await w.gates.sweep();

    should(raised).equal(0);
    should(w.obligations.scans.all).equal(0);
  });

  it('should look at no card on its own while sweeping 100 cards that hold an open ask', async () => {
    const tasks = Array.from({ length: 100 }, (_, i) => external({ id: `F${i + 1}` }));
    const w = fixture(tasks);
    for (const each of tasks) await w.service.trigger(each.id, 'release.running');
    w.boardCalls.card = 0;

    await w.gates.sweep();

    should(w.boardCalls.card).equal(0);
    should(w.obligations.openEntries()).have.length(100);
  });

  it('should read Asks twice for a pass over 3000 gate cards, not twice per card', async () => {
    const tasks = Array.from({ length: 3000 }, (_, i) => external({ id: `F${i + 1}` }));
    const w = fixture(tasks);
    for (const each of tasks) await w.service.trigger(each.id, 'release.running');
    should(w.obligations.openEntries()).have.length(3000);
    w.obligations.scans.all = 0;
    w.obligations.scans.perCard = 0;

    const raised = await w.gates.sweep();

    should(raised).equal(0);
    should(w.obligations.scans.all).equal(2);
    should(w.obligations.scans.perCard).equal(0);
  }, 60_000);

  it('should stop a pass at the next card once its signal aborts', async () => {
    const tasks = Array.from({ length: 20 }, (_, i) => external({ id: `F${i + 1}` }));
    const w = fixture(tasks);
    const controller = new AbortController();
    controller.abort();

    await w.gates.sweep(controller.signal).then(
      () => should.fail(undefined, undefined, 'a stopped pass must not complete'),
      (error: unknown) => should((error as Error).name).equal('AbortError'),
    );

    should(w.obligations.scans.perCard).equal(0);
  });

  it('should withdraw the ask when the owner moves the card on without answering it', async () => {
    const { world: w, entry } = await atTest();

    await w.service.act('F1', { action: 'move', to: 'implement', reason: 'not ready' }, OWNER);

    should(w.obligations.openEntries()).not.containEql(entry);
  });

  it('should never ask for an internal card: its lead passes the gate', async () => {
    const w = fixture([external({ ask: { text: 'tidy the logs', source: 'session:child' } })]);

    await w.service.trigger('F1', 'release.running');

    should(w.obligations.raised).be.empty();
  });

  it('should raise a plan card’s ask at Plan, and none for a card that waits on a blocker', async () => {
    const w = fixture([external({ laneId: 'todo' })]);
    await w.service.act('F1', { action: 'move', to: 'plan', reason: 'plan first' }, { kind: 'owner' });

    should(w.obligations.raised.map(draft => draft.entry)).eql([`gate:F1:plan:${w.stored().history.at(-1)?.seq ?? 0}`]);
  });

  it('should leave the card where it is and warn when Asks cannot be written', async () => {
    const w = fixture([external()]);
    w.obligations.failing = true;

    await w.service.trigger('F1', 'release.running');

    should(w.stored().laneId).equal('tested');
    should(w.warnings.some(warning => warning.includes('could not follow it'))).be.true();
  });
});

describe('answering a card ask', () => {
  it('should move the card first, as the owner, on Done, and apply the answer once by its answer id', async () => {
    // Arrange
    const { world: w, entry } = await atTest();

    // Act
    const first = await w.answer(entry, { answerId: 'ans-1', choice: 'Done' });
    const replay = await w.answer(entry, { answerId: 'ans-1', choice: 'Done' });

    // Assert
    should(first).eql({ handled: true, applied: true });
    should(replay).eql({ handled: true, applied: true });
    should(w.stored().laneId).equal('closed');
    should(w.stored().history.filter(event => event.type === 'moved')).have.length(2);
  });

  it('should refuse an answer that is not the owner’s and leave the card where it is', async () => {
    const { world: w, entry } = await atTest();

    const outcome = await w.answer(entry, { choice: 'Done', human: false });

    should(outcome).match({ handled: true, refused: { code: 'forbidden' } });
    should(w.stored().laneId).equal('tested');
  });

  it('should refuse an answer for a gate the card has already left, and withdraw the stale ask', async () => {
    const { world: w, entry } = await atTest();
    await w.service.act('F1', { action: 'move', to: 'implement', reason: 'back' }, OWNER);

    const outcome = await w.answer(entry, { choice: 'Done' });

    should(outcome).match({ handled: true, refused: { code: 'moved-on' } });
    should(w.stored().laneId).equal('implement');
  });

  it('should not handle an entry that is not a gate’s', async () => {
    const { world: w } = await atTest();

    should(
      await w.gates.answer({
        answerId: 'x',
        ask: { ferret: 'lead', id: 'A9' },
        entry: 'something-else',
        human: true,
        caller: OWNER,
      }),
    ).eql({
      handled: false,
    });
  });

  it('should refuse a choice the gate does not have', async () => {
    const { world: w, entry } = await atTest();

    const outcome = await w.answer(entry, { choice: 'Maybe' });

    should(outcome).match({ handled: true, refused: { code: 'invalid' } });
    should(w.stored().laneId).equal('tested');
  });

  it('should send a Not good back with the owner’s words, and refuse one without words', async () => {
    // Arrange
    const { world: w, entry } = await atTest();

    // Act
    const bare = await w.answer(entry, { choice: 'Not good' });
    const said = await w.answer(entry, { choice: 'Not good', text: 'the badge is clipped' });

    // Assert
    should(bare).match({ handled: true, refused: { code: 'invalid' } });
    should(said).eql({ handled: true, applied: true });
    should(w.stored().laneId).not.equal('tested');
    should(w.stored().clarifications.at(-1)?.text).containEql('the badge is clipped');
  });

  it('should treat the owner’s words alone, with no choice, as the gate’s Not good', async () => {
    const { world: w, entry } = await atTest();

    const outcome = await w.answer(entry, { text: 'the badge is clipped' });

    should(outcome).eql({ handled: true, applied: true });
    should(w.stored().laneId).not.equal('tested');
  });

  it('should keep a one-option gate’s card where it is on "Not yet", tell its ferret, and keep the words as the owner’s', async () => {
    // Arrange: the Plan gate offers only "OK to build", so "Not yet" is its second answer
    const w = fixture([external({ laneId: 'todo' })]);
    await w.service.act('F1', { action: 'move', to: 'plan', reason: 'plan first' }, OWNER);
    const [open] = await w.obligations.open('F1');

    // Act
    const outcome = await w.answer(open?.entry ?? '', { choice: 'Not yet', text: 'after lunch' });

    // Assert
    should(outcome).eql({ handled: true, applied: true });
    should(w.stored().laneId).equal('plan');
    should(w.told.map(each => each.message).join('\n')).containEql('after lunch');
    should(w.stored().clarifications.at(-1)?.text).equal('after lunch');
  });

  it('should write the owner’s Not yet words under the answer’s id, so the card database keeps them once however often the answer is applied', async () => {
    const w = fixture([external({ laneId: 'todo' })]);
    await w.service.act('F1', { action: 'move', to: 'plan', reason: 'plan first' }, OWNER);
    const [open] = await w.obligations.open('F1');

    await w.answer(open?.entry ?? '', { answerId: 'ans-first', choice: 'Not yet', text: 'after lunch' });

    should(w.acts.map(each => [each.request.action, each.requestId])).eql([['clarify', 'gate-answer:ans-first']]);
  });

  it('should keep the owner’s Not yet words once when the same words come again under ANOTHER answer id (the first committed, then threw)', async () => {
    const w = fixture([external({ laneId: 'todo' })], { throwsAfterCommit: request => request.action === 'clarify' });
    await w.service.act('F1', { action: 'move', to: 'plan', reason: 'plan first' }, OWNER);
    const [open] = await w.obligations.open('F1');

    const first = await w
      .answer(open?.entry ?? '', { answerId: 'click-1', choice: 'Not yet', text: 'after lunch' })
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
    const second = await w.answer(open?.entry ?? '', { answerId: 'click-2', choice: 'Not yet', text: 'after lunch' });

    should(first).be.instanceOf(BoardUnavailableError);
    should(second).eql({ handled: true, applied: true });
    should(w.stored().clarifications.filter(note => note.text === 'after lunch')).have.length(1);
    should(w.acts).have.length(1);
  });

  it('should refuse files with anything but a Not good, and where this daemon carries none', async () => {
    const { world: w, entry } = await atTest();
    const att = { from: 'grandchild', ids: [`att_${'a'.repeat(64)}`] };

    const wrong = await w.answer(entry, { choice: 'Done', attachments: att });

    should(wrong).match({ handled: true, refused: { code: 'invalid' } });
    should(w.stored().laneId).equal('tested');
  });
});

describe('a try-it is asked only when there is something to try', () => {
  it('should close a card whose How to test says nothing to try, with the reason, and ask nobody', async () => {
    const w = fixture([external({ howToTest: 'Nothing to try: docs only' })]);

    await w.service.trigger('F1', 'release.running');

    should(w.obligations.raised).be.empty();
    should(w.stored().laneId).equal('closed');
    should(JSON.stringify(w.stored().history)).containEql('Nothing to try');
  });

  it('should ask nothing for a card that is blocked, and ask once it is unblocked', async () => {
    const w = fixture([external({ blocked: { on: 'external', reason: 'vendor', since: NOW } })]);
    await w.service.trigger('F1', 'release.running');
    should(w.obligations.raised).be.empty();
    should(w.stored().laneId).equal('tested');

    await w.service.act('F1', { action: 'unblock' }, { kind: 'owner' });

    should(w.obligations.raised).have.length(1);
  });
});

describe('the boot backfill and the sweep', () => {
  it('should raise the ask of every card at a gate, once, and count them', async () => {
    const w = fixture([
      external({
        laneId: 'tested',
        history: [
          {
            seq: 1,
            at: NOW,
            actor: { kind: 'ferret', name: 'child', ferret: 'child' },
            type: 'created',
            laneId: 'tested',
          },
        ],
      }),
    ]);

    const first = await w.gates.backfill();
    const second = await w.gates.backfill();

    should(first).equal(1);
    should(second).equal(0);
    should(w.obligations.raised).have.length(1);
  });

  it('should give the event loop a turn every PASS_CHUNK tasks while a pass puts nothing (bs-M: a settled-promise loop starves timers)', async () => {
    const count = 120;
    const tasks = Array.from({ length: count }, (_, i) => external({ id: `F${i + 1}`, laneId: 'tested' }));
    let turns = 0;
    const w = fixture(tasks, {
      yieldToLoop: async () => {
        turns += 1;
      },
    });
    await w.gates.backfill();
    turns = 0;

    const raised = await w.gates.sweep();

    should(raised).equal(0);
    should(turns).be.aboveOrEqual(Math.ceil(count / PASS_CHUNK));
  });

  it('should give the event loop a turn after every ask a backfill raises', async () => {
    const tasks = Array.from({ length: 7 }, (_, i) => external({ id: `F${i + 1}`, laneId: 'tested' }));
    let turns = 0;
    const w = fixture(tasks, {
      yieldToLoop: async () => {
        turns += 1;
      },
    });

    const raised = await w.gates.backfill();

    should(raised).equal(7);
    should(turns).be.aboveOrEqual(7);
  });

  it('should write nothing on a second tick with nothing changed: no raise, no withdraw, one read of Asks per kind', async () => {
    const tasks = Array.from({ length: 5 }, (_, i) => external({ id: `F${i + 1}`, laneId: 'tested' }));
    const w = fixture(tasks);
    await w.gates.backfill();
    const raisedBefore = w.obligations.raised.length;
    const openBefore = [...w.obligations.openEntries()];
    w.obligations.scans.all = 0;

    const raised = await w.gates.sweep();

    should(raised).equal(0);
    should(w.obligations.raised).have.length(raisedBefore);
    should(w.obligations.openEntries()).eql(openBefore);
    should(w.obligations.scans.perCard).equal(0);
  });

  it('should withdraw an ask whose card moved on while nobody watched', async () => {
    const { world: w, entry } = await atTest();
    w.store.cards.set('F1', { ...w.stored(), laneId: 'implement' });

    await w.gates.sweep();

    should(w.obligations.openEntries()).not.containEql(entry);
  });

  it('should keep only the newest open ask of a card when two entries are open, and say where it is asking', async () => {
    const { world: w, entry } = await atTest();

    should(await w.gates.asking('F1')).match({ ferret: 'grandchild' });
    should(w.obligations.openEntries()).eql([entry]);
  });
});

describe('#1552 (models Asks’ per-ferret turn, its KeyedSerialQueue) an answer applied inside that turn: the card moves first, then Asks records it, and nothing waits on itself', () => {
  const DEADLOCK_MS = 2000;

  /** Rejects when `work` has not settled in time: an answer that waits on its own turn never does. */
  const within = async <T>(work: Promise<T>): Promise<T> =>
    await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error('the answer never returned: it waits on the turn it runs in')), DEADLOCK_MS);
      }),
    ]);

  /**
   * Asks' answer route for a source question: in the ferret's turn it calls the source's `apply` FIRST and records
   * the answer only when `apply` said applied; `asks.answered` is delivered after that turn's write.
   */
  const answerThroughAsks = async (
    w: ReturnType<typeof fixture>,
    turns: AsksTurns,
    entry: string,
    overrides: Partial<GateAnswer>,
  ) => {
    const ferret = w.obligations.ferretOf(entry);
    const states: (string | undefined)[] = [];
    const outcome = await within(
      turns.run(ferret, async () => {
        const applied = await w.gates.answer({
          answerId: `ans-${entry}`,
          ask: { ferret, id: 'A1' },
          entry,
          human: true,
          caller: OWNER,
          ...overrides,
        });
        states.push(w.obligations.stateOf(entry), w.stored().laneId);
        if (applied.handled && 'applied' in applied) w.obligations.markAnswered(entry);
        return applied;
      }),
    );
    if (outcome.handled && 'applied' in outcome) await within(w.gates.recorded(entry));
    // Work the answer left for after Asks' turn queues behind it: one more turn of that ferret runs after it.
    await Bun.sleep(5);
    await within(turns.run(ferret, async () => undefined));
    return { outcome, during: states };
  };

  const atTestLocked = async () => {
    const turns = new AsksTurns();
    const w = fixture([external()], { turns });
    await w.service.trigger('F1', 'release.running');
    const [open] = await w.obligations.open('F1');
    if (open === undefined) throw new Error('expected an obligation at To test');
    return { w, turns, entry: open.entry };
  };

  it('should return a Done, with the card moved while the ask was still open, then the ask answered (never withdrawn)', async () => {
    // Arrange
    const { w, turns, entry } = await atTestLocked();

    // Act
    const { outcome, during } = await answerThroughAsks(w, turns, entry, { choice: 'Done' });

    // Assert: the task moved FIRST (the ask still open), then Asks recorded the answer
    should(outcome).eql({ handled: true, applied: true });
    should(during).eql(['open', 'closed']);
    should(w.obligations.stateOf(entry)).equal('answered');
    should(w.obligations.openEntries()).be.empty();
  });

  it('should return a Not good (reopen) and leave no ask open once Asks recorded it', async () => {
    const { w, turns, entry } = await atTestLocked();

    const { outcome } = await answerThroughAsks(w, turns, entry, { choice: 'Not good', text: 'the badge is clipped' });

    should(outcome).eql({ handled: true, applied: true });
    should(w.stored().laneId).not.equal('tested');
    should(w.obligations.stateOf(entry)).equal('answered');
    should(w.obligations.openEntries()).be.empty();
  });

  it('should refuse an answer to a gate the card left without waiting on itself, and withdraw that ask after Asks’ turn', async () => {
    // Arrange: the owner moved the task on the board; the ask is left open (a write that was missed)
    const { w, turns, entry } = await atTestLocked();
    w.store.cards.set('F1', { ...w.stored(), laneId: 'implement' });

    // Act
    const { outcome, during } = await answerThroughAsks(w, turns, entry, { choice: 'Done' });

    // Assert: refused, the ask still open while Asks' turn ran, and withdrawn after it
    should(outcome).match({ handled: true, refused: { code: 'moved-on' } });
    should(during[0]).equal('open');
    should(w.obligations.stateOf(entry)).equal('withdrawn');
    should(w.stored().laneId).equal('implement');
  });

  it('should keep the ferret’s later asks working after an answer: a second card’s ask is raised in its own turn', async () => {
    const { w, turns, entry } = await atTestLocked();
    await answerThroughAsks(w, turns, entry, { choice: 'Done' });

    // The next write of that ferret's board takes its turn and returns.
    await within(w.obligations.withdraw('gate:F9:tested:1'));
    should(w.obligations.openEntries()).be.empty();
  });
});

describe('a gate that cannot reach its neighbours says so and goes on', () => {
  it('should warn, not throw, when the sweep cannot list the open asks', async () => {
    const { world: w } = await atTest();
    w.obligations.openFails = true;

    await w.gates.sweep();

    should(w.warnings.some(warning => warning.includes('the sweep of stray task asks failed'))).be.true();
  });

  it('should warn and go on to the next card when one card’s ask cannot be put', async () => {
    const w = fixture([external({ id: 'F1' as TaskId, laneId: 'tested' })]);
    w.obligations.failing = true;

    should(await w.gates.backfill()).equal(0);

    should(w.warnings.some(warning => warning.includes('could not be put'))).be.true();
  });

  it('should withdraw the stale twin and keep the ask for the gate the card is at now', async () => {
    const { world: w, entry } = await atTest();
    await w.obligations.raise({
      entry: 'gate:F1:tested:0',
      input: { kind: 'choice', from: 'grandchild', about: { kind: 'task', ref: 'F1' } },
    } as unknown as GateAskDraft);
    should(w.obligations.openEntries()).containEql('gate:F1:tested:0');

    await w.gates.sweep();

    should(w.obligations.openEntries()).eql([entry]);
  });

  it('should warn when a stale ask cannot be taken back after a refused answer', async () => {
    const { world: w, entry } = await atTest();
    await w.service.act('F1', { action: 'move', to: 'implement', reason: 'back' }, OWNER);
    w.obligations.withdrawFails = true;

    const outcome = await w.answer(entry, { choice: 'Done' });
    await new Promise(resolve => setTimeout(resolve, 5));

    should(outcome).match({ handled: true, refused: { code: 'moved-on' } });
    should(w.warnings.some(warning => warning.includes('could not follow the answer'))).be.true();
  });
});

describe('an answer the board or the ferret does not take', () => {
  it('should refuse as not-moved, and look at the card’s ask again, when the board refuses the move', async () => {
    const w = fixture([external()], {
      actFails: request => request.action === 'move',
      actError: new BoardError('version-conflict', 'the board refused'),
    });
    await w.service.trigger('F1', 'release.running');
    const [open] = await w.obligations.open('F1');

    const outcome = await w.answer(open?.entry ?? '', { choice: 'Done' });

    should(outcome).match({ handled: true, refused: { code: 'not-moved', retry: true } });
    should(JSON.stringify(outcome)).containEql('the board refused');
    should(w.stored().laneId).equal('tested');
  });

  it('should refuse for good (no retry) when the board itself gives its verdict, and retry a lost race', async () => {
    for (const [error, retry] of [
      [new BoardError('invalid', 'already in that lane'), false],
      [new BoardError('forbidden', 'not yours to move'), false],
      [new BoardError('reason-required', 'say why'), false],
      [new BoardError('not-found', 'no such task'), false],
      [new BoardError('version-conflict', 'read it again'), true],
    ] as const) {
      const w = fixture([external()], { actFails: request => request.action === 'move', actError: error });
      await w.service.trigger('F1', 'release.running');
      const [open] = await w.obligations.open('F1');

      const outcome = await w.answer(open?.entry ?? '', { choice: 'Done' });

      should(outcome).match({ handled: true, refused: { code: 'not-moved' } });
      should('retry' in (outcome as { refused: object }).refused).equal(retry);
    }
  });

  it('should THROW, not refuse, when a board act fails any other way: the write may have committed, so the answer stays owed', async () => {
    for (const error of [new BoardUnavailableError('the store is damaged'), new Error('the disk went away')]) {
      const w = fixture([external()], { actFails: request => request.action === 'move', actError: error });
      await w.service.trigger('F1', 'release.running');
      const [open] = await w.obligations.open('F1');

      const outcome = await w.answer(open?.entry ?? '', { choice: 'Done' }).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );

      should(outcome).equal(error);
    }
  });

  it('should answer the retry of a move that committed and then threw as APPLIED (not "nothing was moved"), and tell the ferret once', async () => {
    const w = fixture([external()], { throwsAfterCommit: request => request.action === 'move' });
    await w.service.trigger('F1', 'release.running');
    const [open] = await w.obligations.open('F1');

    const first = await w.answer(open?.entry ?? '', { answerId: 'click-1', choice: 'Done' }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    // The task DID move, and nobody was told yet: the first try never got that far.
    should(first).be.instanceOf(BoardUnavailableError);
    should(w.stored().laneId).equal('closed');
    should(w.told).have.length(0);

    const retry = await w.answer(open?.entry ?? '', { answerId: 'click-1', choice: 'Done' });

    should(retry).eql({ handled: true, applied: true });
    should(w.acts.filter(each => each.request.action === 'move')).have.length(1);
    should(w.told.map(each => each.message)).have.length(1);
    should(w.told[0]?.message).containEql('the owner said Done');
    // Once it is applied, the same answer again is a no-op that tells nobody.
    should(await w.answer(open?.entry ?? '', { answerId: 'click-1', choice: 'Done' })).eql({
      handled: true,
      applied: true,
    });
    should(w.told).have.length(1);
  });

  it('should still refuse an answer to a gate the task left WITHOUT this answer (no receipt): nothing was moved', async () => {
    const w = fixture([external()]);
    await w.service.trigger('F1', 'release.running');
    const [open] = await w.obligations.open('F1');
    await w.service.act('F1', { action: 'move', to: 'closed', reason: 'done elsewhere' }, OWNER);

    const outcome = await w.answer(open?.entry ?? '', { answerId: 'late', choice: 'Done' });

    should(outcome).have.property('refused');
    should((outcome as { refused: { code: string } }).refused.code).equal('moved-on');
  });

  it('should warn that the ferret was not told of a Done, and still apply it', async () => {
    const w = fixture([external()], { toldFails: true });
    await w.service.trigger('F1', 'release.running');
    const [open] = await w.obligations.open('F1');

    const outcome = await w.answer(open?.entry ?? '', { choice: 'Done' });

    should(outcome).eql({ handled: true, applied: true });
    should(w.stored().laneId).equal('closed');
    should(w.warnings.some(warning => warning.includes('could not tell'))).be.true();
  });

  it('should refuse an answer that names no option and brings no words', async () => {
    const { world: w, entry } = await atTest();

    const outcome = await w.answer(entry, {});

    should(outcome).match({ handled: true, refused: { code: 'invalid' } });
    should(JSON.stringify(outcome)).containEql('is answered with one of its options');
  });

  it('should warn when the owner’s Not yet words are not kept, and when the ferret is not told them', async () => {
    const w = fixture([external({ laneId: 'todo' })], {
      toldFails: true,
      actFails: request => request.action === 'clarify',
    });
    await w.service.act('F1', { action: 'move', to: 'plan', reason: 'plan first' }, OWNER);
    const [open] = await w.obligations.open('F1');

    const outcome = await w.answer(open?.entry ?? '', { choice: 'Not yet', text: 'after lunch' });

    should(outcome).eql({ handled: true, applied: true });
    should(w.warnings.some(warning => warning.includes('were not kept'))).be.true();
    should(w.warnings.some(warning => warning.includes('could not tell'))).be.true();
  });
});

describe('the files a Not good brings', () => {
  const att = { from: 'grandchild', ids: [`att_${'a'.repeat(64)}`] };

  it('should refuse files uploaded to a different ferret than the ask’s', async () => {
    const { world: w, entry } = await atTest();

    const outcome = await w.answer(entry, {
      choice: 'Not good',
      text: 'clipped',
      attachments: { from: 'someone-else', ids: att.ids },
    });

    should(outcome).match({ handled: true, refused: { code: 'invalid' } });
    should(JSON.stringify(outcome)).containEql('uploaded to the ferret it is on');
  });

  it('should refuse files where this daemon cannot carry them', async () => {
    const w = fixture([external()], { noCarrier: true });
    await w.service.trigger('F1', 'release.running');
    const [open] = await w.obligations.open('F1');

    const outcome = await w.answer(open?.entry ?? '', { choice: 'Not good', text: 'clipped', attachments: att });

    should(outcome).match({ handled: true, refused: { code: 'invalid' } });
    should(JSON.stringify(outcome)).containEql('cannot carry files');
  });

  it('should leave the card where it is when a file cannot be carried to its ferret', async () => {
    const w = fixture([external()], { carryFails: true });
    await w.service.trigger('F1', 'release.running');
    const [open] = await w.obligations.open('F1');

    const outcome = await w.answer(open?.entry ?? '', { choice: 'Not good', text: 'clipped', attachments: att });

    should(outcome).match({ handled: true, refused: { code: 'not-moved', retry: true } });
    should(JSON.stringify(outcome)).containEql('a file could not be carried');
    should(w.stored().laneId).equal('tested');
  });

  it('should carry the files to the card’s ferret and reopen with them', async () => {
    const w = fixture([external()]);
    await w.service.trigger('F1', 'release.running');
    const [open] = await w.obligations.open('F1');

    const outcome = await w.answer(open?.entry ?? '', { choice: 'Not good', text: 'clipped', attachments: att });

    should(outcome).eql({ handled: true, applied: true });
    should(w.stored().laneId).not.equal('tested');
  });
});

describe('asking the owner again when the board gave up applying their answer', () => {
  it('should raise a fresh ask for the gate the card is still at', async () => {
    const { world: w, entry } = await atTest();
    w.obligations.markAnswered(entry);

    const asked = await w.gates.askAgain(entry);

    should(asked).be.true();
    should(w.obligations.askedAgain.map(draft => draft.entry)).eql([entry]);
  });

  it('should ask nothing for a card that has moved on, a card that is gone, or an entry that is no gate’s', async () => {
    const { world: w, entry } = await atTest();
    await w.service.act('F1', { action: 'move', to: 'closed', reason: 'closed' }, OWNER);

    should(await w.gates.askAgain(entry)).be.false();
    should(await w.gates.askAgain('gate:F99:tested:1')).be.false();
    should(await w.gates.askAgain('lanes:p:1')).be.false();
    should(w.obligations.askedAgain).eql([]);
  });
});

/**
 * The watcher's batch holds the dependency section; a write's gate ask runs once the section is let go and the batch waits
 * for it (`section-followups.ts`). The real lock and the real gates, so both a hang and an early answer would show.
 */
describe('the gate asks of the writes a watcher batch makes', () => {
  const merged = PrLinkSchema.parse({
    url: 'https://github.com/kirinnee/ferretry/pull/940',
    number: 940,
    repo: 'kirinnee/ferretry',
    state: 'merged',
    draft: false,
    checks: 'passing',
    mergedAt: NOW,
    mergeSha: 'a'.repeat(40),
    releasedIn: { version: '4.110.0', tag: 'v4.110.0', at: NOW },
    polledAt: NOW,
  });
  const released = (overrides: Partial<Task> = {}): Task =>
    external({
      laneId: 'released',
      workflow: 'quick',
      links: { prs: [merged], branch: null, commits: [], docs: [] },
      ...overrides,
    });
  const running = { link: [], observed: [], releases: [], runningVersion: '4.110.0' };
  const batch = async (service: BoardService) =>
    await service.githubBatch(async write => await write.recordPullRequests('F1', running, undefined, true));
  const outcomeOf = async (work: Promise<unknown>): Promise<'done' | 'pending'> =>
    await Promise.race([work.then(() => 'done' as const), Bun.sleep(500).then(() => 'pending' as const)]);

  it('should not end the batch before the ask it owes is recorded', async () => {
    // Arrange: Asks takes the raise and holds it
    let let_go = (): void => undefined;
    const held = new Promise<void>(resolve => {
      let_go = resolve;
    });
    let raising = false;
    const w = fixture([released()], {
      serial: new KeyedSerial(),
      beforeRaise: async () => {
        raising = true;
        await held;
      },
    });

    // Act
    const running_ = batch(w.service);
    const early = await outcomeOf(running_);

    // Assert: the task moved, the raise is in flight, and the batch is still waiting for it
    should([early, raising, w.stored().laneId, w.obligations.raised.length]).deepEqual(['pending', true, 'tested', 0]);
    let_go();
    should(await outcomeOf(running_)).equal('done');
    should(w.obligations.raised).have.length(1);
  });

  it('should end when the follow-up closes a task with nothing to try, which takes the section the batch held', async () => {
    const w = fixture([released({ howToTest: 'Nothing to try: docs only' })], { serial: new KeyedSerial() });

    should(await outcomeOf(batch(w.service))).equal('done');
    should([w.stored().laneId, w.obligations.raised.length]).deepEqual(['closed', 0]);
    should(await outcomeOf(w.service.settleAfterWrite())).equal('done');
  });
});
