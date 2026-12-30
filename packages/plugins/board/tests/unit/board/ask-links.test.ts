import { describe, it } from 'bun:test';
import should from 'should';
import { TaskAskLinks, type TaskAskReader, type OpenTaskAsk } from '../../../daemon/lib/board/index.ts';
import { boardTask } from './support.ts';

const ask = (ferret: string, id: string, taskId: string, extra: Partial<OpenTaskAsk> = {}): OpenTaskAsk => ({
  ferret,
  id,
  cardId: taskId,
  ...extra,
});

class FakeAsks implements TaskAskReader {
  reads = 0;
  mentionReads = 0;

  constructor(
    private readonly asks: readonly OpenTaskAsk[],
    private readonly failing = false,
    private readonly mentions: readonly OpenTaskAsk[] = [],
  ) {}

  async mentioned(): Promise<readonly OpenTaskAsk[]> {
    this.reads += 1;
    this.mentionReads += 1;
    if (this.failing) throw new Error('the ledger is damaged');
    return [...this.asks, ...this.mentions];
  }
}

const links = (asks: FakeAsks, warnings: string[] = []) =>
  new TaskAskLinks(asks, { warn: message => warnings.push(message) });

describe("Asks' link to cards", () => {
  it('should group the open card asks by the card each names', async () => {
    // Arrange
    const asks = new FakeAsks([
      ask('lead', 'A1', 'F2'),
      ask('child', 'A1', 'F2'),
      ask('child', 'A2', 'F1'),
      ask('child', 'A3', 'F9'),
    ]);
    const tasks = [boardTask({ id: 'F1' }), boardTask({ id: 'F2', owner: 'lead', assignee: 'child' })];

    // Act
    const found = await links(asks).asksFor(tasks);

    // Assert
    should(found.get('F2')).deepEqual({
      open: [
        { ferret: 'lead', id: 'A1' },
        { ferret: 'child', id: 'A1' },
      ],
      ownerWaits: true,
    });
    should(found.get('F1')).deepEqual({
      open: [{ ferret: 'child', id: 'A2' }],
      ownerWaits: true,
    });
    should(found.has('F9')).be.false();
  });

  it('should show a gate ask on a ledger no card of the board names, because it reads every ledger', async () => {
    const asks = new FakeAsks([ask('stranger', 'A7', 'F1')]);

    const found = await links(asks).asksFor([boardTask({ id: 'F1', owner: 'lead', assignee: 'child' })]);

    should(found.get('F1')?.open).eql([{ ferret: 'stranger', id: 'A7' }]);
  });

  it('should never count a notice: it is context, not an ask', async () => {
    const asks = new FakeAsks([ask('lead', 'A1', 'F1', { notice: true })]);

    const found = await links(asks).asksFor([boardTask({ id: 'F1', owner: 'lead' })]);

    should(found.size).equal(0);
  });

  it('should make ONE Asks read per derivation, whatever the number of cards and ferrets on the board', async () => {
    // Arrange: 600 tasks over 600 distinct ferrets; the read used to be one ledger per ferret
    const tasks = Array.from({ length: 600 }, (_, i) =>
      boardTask({ id: `F${String(i + 1)}`, owner: `owner${String(i)}`, assignee: `helper${String(i)}` }),
    );
    const asks = new FakeAsks([ask('owner3', 'A1', 'F4')]);

    // Act
    const found = await links(asks).asksFor(tasks);

    // Assert
    should(asks.reads).equal(1);
    should(found.get('F4')?.open).eql([{ ferret: 'owner3', id: 'A1' }]);
  });

  it('should list an ask a ferret raised about a card beside the gate ask,', async () => {
    const asks = new FakeAsks([ask('lead', 'A1', 'F1')], false, [ask('lead', 'A3', 'F1'), ask('lead', 'A4', 'F2')]);

    const found = await links(asks).asksFor([boardTask({ id: 'F1', owner: 'lead' })]);

    should(found.get('F1')).deepEqual({
      open: [
        { ferret: 'lead', id: 'A1' },
        { ferret: 'lead', id: 'A3' },
      ],
      ownerWaits: true,
    });
    should(found.has('F2')).be.false();
  });

  it('should list a card carried by a ferret-raised ask alone, and an ask that is also its gate once', async () => {
    const asks = new FakeAsks([ask('lead', 'A1', 'F1')], false, [ask('lead', 'A1', 'F1'), ask('child', 'A2', 'F2')]);

    const found = await links(asks).asksFor([boardTask({ id: 'F1' }), boardTask({ id: 'F2' })]);

    should(found.get('F1')?.open).eql([{ ferret: 'lead', id: 'A1' }]);
    should(found.get('F2')).deepEqual({ open: [{ ferret: 'child', id: 'A2' }], ownerWaits: true });
  });

  it('should cost the cards their asks, not the read, when Asks cannot be read', async () => {
    const warnings: string[] = [];
    const asks = new FakeAsks([], true);

    const found = await links(asks, warnings).asksFor([boardTask({ id: 'F1', owner: 'lead' })]);

    should(found.size).equal(0);
    should(warnings).have.length(1);
    should(warnings[0]).containEql('could not read the asks of the tasks');
  });

  it('should stop with its signal, before and after the one read', async () => {
    const controller = new AbortController();
    const asks = new FakeAsks([ask('lead', 'A1', 'F1')]);
    const reading: TaskAskReader = {
      mentioned: async () => {
        const read = await asks.mentioned();
        controller.abort();
        return read;
      },
    };

    await new TaskAskLinks(reading, { warn: () => undefined })
      .asksFor([boardTask({ id: 'F1' })], controller.signal)
      .then(
        () => should.fail(undefined, undefined, 'a stopped read must not complete'),
        (error: unknown) => should((error as Error).name).equal('AbortError'),
      );
    should(asks.reads).equal(1);
  });

  it('should read Asks once until Asks changes, however many derivations ask', async () => {
    // Arrange
    const asks = new FakeAsks([ask('lead', 'A1', 'F1')], false, [ask('lead', 'A3', 'F1')]);
    const reading = links(asks);
    const tasks = [boardTask({ id: 'F1', owner: 'lead' })];

    // Act
    const first = await reading.asksFor(tasks);
    const second = await reading.asksFor(tasks);
    const concurrent = await Promise.all([reading.asksFor(tasks), reading.asksFor(tasks)]);

    // Assert
    should(asks.reads).equal(1);
    should(asks.mentionReads).equal(1);
    should(second).deepEqual(first);
    should(concurrent[1]).deepEqual(first);
  });

  it('should read Asks again after it changed, and show the new ask', async () => {
    const open: OpenTaskAsk[] = [];
    const asks = new FakeAsks(open);
    const reading = links(asks);
    const tasks = [boardTask({ id: 'F1', owner: 'lead' })];
    should((await reading.asksFor(tasks)).size).equal(0);

    open.push(ask('lead', 'A1', 'F1'));
    reading.invalidate();

    should((await reading.asksFor(tasks)).get('F1')?.open).eql([{ ferret: 'lead', id: 'A1' }]);
    should(asks.reads).equal(2);
  });

  it('should not keep a read that began before Asks changed', async () => {
    // Arrange: the first read is still in flight when the change lands
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    let current: readonly OpenTaskAsk[] = [];
    let reads = 0;
    const reading = new TaskAskLinks(
      {
        mentioned: async () => {
          reads += 1;
          const seen = current;
          if (reads === 1) await held;
          return seen;
        },
      },
      { warn: () => undefined },
    );
    const tasks = [boardTask({ id: 'F1', owner: 'lead' })];

    // Act
    const stale = reading.asksFor(tasks);
    current = [ask('lead', 'A1', 'F1')];
    reading.invalidate();
    release();
    await stale;
    const fresh = await reading.asksFor(tasks);

    // Assert
    should(reads).equal(2);
    should(fresh.get('F1')?.open).eql([{ ferret: 'lead', id: 'A1' }]);
  });

  it('should not keep a read that failed: the next derivation tries Asks again', async () => {
    let failing = true;
    const asks = new FakeAsks([ask('lead', 'A1', 'F1')]);
    const reading = new TaskAskLinks(
      {
        mentioned: async () => (failing ? Promise.reject(new Error('the ledger is damaged')) : await asks.mentioned()),
      },
      { warn: () => undefined },
    );
    const tasks = [boardTask({ id: 'F1', owner: 'lead' })];
    should((await reading.asksFor(tasks)).size).equal(0);

    failing = false;
    should((await reading.asksFor(tasks)).get('F1')?.open).eql([{ ferret: 'lead', id: 'A1' }]);
  });
});

describe('the tasks an ask belongs to', () => {
  it('should answer, for the asks named, the tasks that carry each: two asks that name tasks', async () => {
    // Arrange
    const asks = new FakeAsks([ask('lead', 'A1', 'F2')], false, [ask('child', 'A2', 'F1'), ask('child', 'A2', 'F2')]);

    // Act
    const found = await links(asks).tasksOf([
      { ferret: 'lead', id: 'A1' },
      { ferret: 'child', id: 'A2' },
      { ferret: 'child', id: 'A9' },
    ] as never);

    // Assert
    should(found).not.equal(undefined);
    should([...(found ?? [])]).eql([
      ['lead/A1', ['F2']],
      ['child/A2', ['F1', 'F2']],
    ]);
  });

  it('should answer nothing at all, never a partial link, when either read of Asks failed', async () => {
    // Arrange: Asks cannot be read
    const asks = new FakeAsks([], true, [ask('child', 'A2', 'F1')]);

    // Act
    const found = await links(asks, []).tasksOf([{ ferret: 'child', id: 'A2' }] as never);

    // Assert
    should(found).equal(undefined);
  });
});

describe('Who a question waits on: the badge and the page list read the mark', () => {
  const tasks = [boardTask({ id: 'F1' }), boardTask({ id: 'F2' }), boardTask({ id: 'F3' })];
  const found = async (...asks: OpenTaskAsk[]) => await links(new FakeAsks(asks)).asksFor(tasks);

  it('says an owner mark waits for him and stands on the page; one question on three tasks marks all three', async () => {
    const got = await found(
      ask('f', 'A1', 'F1', { mark: 'owner' }),
      ask('f', 'A2', 'F1', { mark: 'owner' }),
      ask('f', 'A2', 'F2', { mark: 'owner' }),
      ask('f', 'A2', 'F3', { mark: 'owner' }),
    );
    should([...got].map(([id, entry]) => `${id}:${String(entry.ownerWaits)}:${entry.open.length}`)).deepEqual([
      'F1:true:2',
      'F2:true:1',
      'F3:true:1',
    ]);
  });

  it('puts a question he put off on the task’s page and does not call it waiting; it comes back with the clock', async () => {
    const got = await found(ask('f', 'A1', 'F1', { mark: 'owner-later' }));
    should(got.get('F1')).deepEqual({ open: [{ ferret: 'f', id: 'A1' }], ownerWaits: false });
  });

  it('keeps a helper’s question to its lead off the page and off the badge', async () => {
    const got = await found(ask('f', 'A1', 'F1', { mark: 'lead' }));
    should(got.get('F1')).deepEqual({ open: [], ownerWaits: false });
  });

  it('lets a question the program raised about a task (a plan to approve, a merge) hold the badge, with no ferret on the page', async () => {
    const got = await found(ask('', 'A1', 'F1', { mark: 'owner', program: true }));
    should(got.get('F1')).deepEqual({ open: [], ownerWaits: true });
  });

  it('does not call a plan or a design waiting while its yes is the lead’s to give, and still counts what the lead asks about it', async () => {
    const yes = [
      { kind: 'decision', on: null, freedBy: 'spec-approval', since: '2026-10-01T00:00:00.000Z', note: 'his yes' },
    ];
    const at = (id: string, work: object, over: object = {}) => boardTask({ id, work, ...over } as never);
    const cards = [
      at('F1', { kind: 'make', stage: 'spec' }),
      at('F2', { kind: 'make', stage: 'discovery' }),
      at('F3', { kind: 'find-out', stage: 'work' }),
      at('F4', { kind: 'make', stage: 'spec' }, { worldBlocks: yes }),
      at('F5', { kind: 'make', stage: 'work' }),
    ];
    const program = cards.map(({ id }, at) => ask('', `A${String(at + 1)}`, id, { mark: 'owner', program: true }));
    const waits = async (...more: OpenTaskAsk[]) => {
      const got = await links(new FakeAsks([...program, ...more])).asksFor(cards);
      return [...got].flatMap(([id, entry]) => (entry.ownerWaits ? [id as string] : []));
    };
    should(await waits()).deepEqual(['F4', 'F5']);
    should(await waits(ask('f', 'A9', 'F1', { mark: 'owner' }))).deepEqual(['F1', 'F4', 'F5']);
  });

  it('keeps the old read (no mark) as the owner’s', async () => {
    const got = await found(ask('f', 'A1', 'F1'));
    should(got.get('F1')).deepEqual({ open: [{ ferret: 'f', id: 'A1' }], ownerWaits: true });
  });
});
