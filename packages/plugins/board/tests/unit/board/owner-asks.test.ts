/**
 * THE OWNER'S OPEN ASKS, GROUPED BY PROJECT (`OwnerAsksByProject`), over Asks and the project list as fakes that count how
 * often each is read: where an ask is filed, what makes the index read Asks again, and which reads it never keeps.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { OwnerAsksByProject, type OwnerAsk, type OwnerAsksSource } from '../../../daemon/lib/board/index.ts';
import { OTHER_PROJECT, PROJECT } from './support.ts';

const THIRD = '33333333-3333-4333-8333-333333333333';
const EMPTY = '44444444-4444-4444-8444-444444444444';

/** One ask as Asks' `in: me` names it: on the board of the ferret that raised it (`from`) and of the one it is about. */
type Row = OwnerAsk & { readonly ferrets: readonly string[] };

/** An ask `ferret` raised, about `about` when one is given: on both boards, and a tap opens it on the one that raised it. */
const raised = (id: string, ferret: string, about?: string): Row => ({
  id,
  from: ferret,
  ferret,
  ferrets: about === undefined ? [ferret] : [ferret, about],
});

/** An ask no ferret raised (the Warden's move approval), about `about`: on that ferret's board, where a tap opens it. */
const unraised = (id: string, about: string): Row => ({ id, ferret: about, ferrets: [about] });

/** The ask as a caller gets it: filed, without the boards it is on. */
const filed = (id: string, from: string): OwnerAsk => ({ id, from, ferret: from });

/** A promise a test resolves by hand: to hold a read in flight, or to wait until one has begun. */
const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>(done => (resolve = done));
  return { promise, resolve: () => resolve() };
};

/** A source over one project every ferret works in, whose revision never changes on its own. */
const sourceOf = (rows: OwnerAsksSource['rows']): OwnerAsksSource => ({
  rows,
  projectsRevision: async () => 'r1',
  projectsOf: async ferrets => new Map(ferrets.map(ferret => [ferret, PROJECT] as const)),
});

/** Asks and the project list as fakes that count how often each is read. */
class FakeAsks implements OwnerAsksSource {
  reads = 0;
  /** Every list of ferrets the project rule was asked about, each read. */
  readonly asked: (readonly string[])[] = [];
  /** One string that changes when a ferret's project may have. */
  revision = 'r1';
  failing = false;

  constructor(
    /** The owner's open asks; a test may change them between two reads. */
    readonly open: Row[] = [],
    /** Per ferret: the project it works in; a ferret not named is in none. */
    readonly works: Readonly<Record<string, string>> = {},
  ) {}

  async rows(): Promise<readonly Row[]> {
    this.reads += 1;
    if (this.failing) throw new Error('Asks is down');
    return this.open;
  }

  async projectsRevision(): Promise<string> {
    return this.revision;
  }

  async projectsOf(ferrets: readonly string[]): Promise<ReadonlyMap<string, string>> {
    this.asked.push(ferrets);
    return new Map(Object.entries(this.works).filter(([ferret]) => ferrets.includes(ferret)));
  }
}

/** Asks the index for every project, once a round. */
const everywhere = async (subject: OwnerAsksByProject, rounds: number): Promise<(readonly OwnerAsk[])[]> => {
  const answers: (readonly OwnerAsk[])[] = [];
  for (let round = 0; round < rounds; round += 1) {
    for (const project of [PROJECT, OTHER_PROJECT, THIRD]) answers.push(await subject.of(project));
  }
  return answers;
};

describe('the owner’s open asks, by project', () => {
  it('should file each ask under the project of every ferret whose board it is on: the one that raised it, and the one it is about', async () => {
    // Arrange: A1 raised by lead about helper; A2 raised by nobody (the Warden's) about clerk; A3 raised by clerk
    const asks = new FakeAsks([raised('A1', 'lead', 'helper'), unraised('A2', 'clerk'), raised('A3', 'clerk')], {
      lead: PROJECT,
      helper: OTHER_PROJECT,
      clerk: THIRD,
    });
    const subject = new OwnerAsksByProject(asks);

    // Act
    const raisers = await subject.of(PROJECT);
    const askedAbout = await subject.of(OTHER_PROJECT);
    const clerks = await subject.of(THIRD);

    // Assert: A1 is on two boards, so two projects list it; A2 is on clerk's board alone
    should(raisers).eql([filed('A1', 'lead')]);
    should(askedAbout).eql([filed('A1', 'lead')]);
    should(clerks).eql([{ id: 'A2', ferret: 'clerk' }, filed('A3', 'clerk')]);
  });

  it('should give a project none of the asks when no ferret of it has one', async () => {
    // Arrange
    const asks = new FakeAsks([raised('A1', 'lead')], { lead: PROJECT });
    const subject = new OwnerAsksByProject(asks);

    // Act
    const actual = await subject.of(EMPTY);

    // Assert
    should(actual).eql([]);
  });

  it('should list an ask once by id, however many ferrets of a project it is on and however many times Asks gives it', async () => {
    // Arrange: A1 raised by lead about helper, both in one project, and Asks gives it twice
    const asks = new FakeAsks([raised('A1', 'lead', 'helper'), raised('A1', 'lead')], {
      lead: PROJECT,
      helper: PROJECT,
    });
    const subject = new OwnerAsksByProject(asks);

    // Act
    const actual = await subject.of(PROJECT);

    // Assert
    should(actual).eql([filed('A1', 'lead')]);
  });

  it('should file nowhere an ask whose ferret the project rule does not name', async () => {
    // Arrange: A1 is on the boards of lead (in PROJECT) and of ghost (in no project); A2 is on ghost's board alone
    const asks = new FakeAsks([raised('A1', 'lead', 'ghost'), raised('A2', 'ghost')], { lead: PROJECT });
    const subject = new OwnerAsksByProject(asks);

    // Act
    const actual = await subject.of(PROJECT);

    // Assert: A1 is still filed for lead; A2 for nobody
    should(actual).eql([filed('A1', 'lead')]);
  });

  it('should read Asks once, and ask the project rule about each ferret once, however many projects and callers ask', async () => {
    // Arrange: four asks over three ferrets, A1 on two boards and given twice
    const asks = new FakeAsks(
      [raised('A1', 'lead', 'helper'), raised('A1', 'lead'), raised('A2', 'helper'), raised('A3', 'clerk')],
      { lead: PROJECT, helper: OTHER_PROJECT, clerk: THIRD },
    );
    const subject = new OwnerAsksByProject(asks);

    // Act: every project, twice
    const actual = await everywhere(subject, 2);

    // Assert: six answers from one read, and one list in which each ferret is named once
    should(actual.slice(0, 3)).eql([
      [filed('A1', 'lead')],
      [filed('A1', 'lead'), filed('A2', 'helper')],
      [filed('A3', 'clerk')],
    ]);
    should(actual.slice(3)).eql(actual.slice(0, 3));
    should(asks.reads).equal(1);
    should(asks.asked).eql([['lead', 'helper', 'clerk']]);
  });

  it('should read Asks again after it changed, and answer the new ask', async () => {
    // Arrange
    const asks = new FakeAsks([raised('A1', 'lead')], { lead: PROJECT });
    const subject = new OwnerAsksByProject(asks);
    await subject.of(PROJECT);

    // Act: a new ask is raised, and nothing tells the index until Asks says it changed
    asks.open.push(raised('A2', 'lead'));
    const unnotified = await subject.of(PROJECT);
    subject.invalidate();
    const notified = await subject.of(PROJECT);

    // Assert
    should(unnotified).eql([filed('A1', 'lead')]);
    should(notified).eql([filed('A1', 'lead'), filed('A2', 'lead')]);
    should(asks.reads).equal(2);
  });

  it('should file the asks anew when the project list changed, so none stays under a project its ferret left', async () => {
    // Arrange: lead works in PROJECT
    const works = { lead: PROJECT };
    const asks = new FakeAsks([raised('A1', 'lead')], works);
    const subject = new OwnerAsksByProject(asks);
    await subject.of(PROJECT);

    // Act: the project list changes (lead moved), and Asks did not
    works.lead = OTHER_PROJECT;
    asks.revision = 'r2';
    const left = await subject.of(PROJECT);
    const moved = await subject.of(OTHER_PROJECT);

    // Assert: and the new filing is kept
    should(left).eql([]);
    should(moved).eql([filed('A1', 'lead')]);
    should(await subject.of(OTHER_PROJECT)).eql(moved);
    should(asks.reads).equal(2);
  });

  it('should not keep a read that failed: it rejects with the reason, and the next caller reads Asks again', async () => {
    // Arrange
    const asks = new FakeAsks([raised('A1', 'lead')], { lead: PROJECT });
    const subject = new OwnerAsksByProject(asks);
    asks.failing = true;

    // Act
    let failure: unknown;
    await subject.of(PROJECT).catch((error: unknown) => (failure = error));
    asks.failing = false;
    const recovered = await subject.of(PROJECT);

    // Assert
    should(failure).be.instanceOf(Error).and.have.property('message', 'Asks is down');
    should(recovered).eql([filed('A1', 'lead')]);
    should(asks.reads).equal(2);
  });

  it('should share one read of Asks between the callers that ask while it is in flight', async () => {
    // Arrange: every read of Asks is held until both callers have asked
    const begun = deferred();
    const held = deferred();
    let reads = 0;
    const subject = new OwnerAsksByProject(
      sourceOf(async () => {
        reads += 1;
        begun.resolve();
        await held.promise;
        return [raised('A1', 'lead')];
      }),
    );

    // Act: a second caller asks while the first read is in flight
    const first = subject.of(PROJECT);
    await begun.promise;
    const second = subject.of(PROJECT);
    held.resolve();
    const actual = await Promise.all([first, second]);

    // Assert
    should(actual).eql([[filed('A1', 'lead')], [filed('A1', 'lead')]]);
    should(reads).equal(1);
  });

  it('should never keep a read that began before Asks changed as the answer after it', async () => {
    // Arrange: the first read of Asks is held in flight, and says when it has begun
    const begun = deferred();
    const held = deferred();
    let open: readonly Row[] = [raised('A1', 'lead')];
    let reads = 0;
    const subject = new OwnerAsksByProject(
      sourceOf(async () => {
        reads += 1;
        const seen = open;
        if (reads === 1) {
          begun.resolve();
          await held.promise;
        }
        return seen;
      }),
    );

    // Act: the change lands while that read is in flight
    const stale = subject.of(PROJECT);
    await begun.promise;
    open = [raised('A2', 'lead')];
    subject.invalidate();
    const fresh = await subject.of(PROJECT);
    held.resolve();

    // Assert: the first caller is answered what it read; every later caller gets the newer answer, from no further read
    should(await stale).eql([filed('A1', 'lead')]);
    should(fresh).eql([filed('A2', 'lead')]);
    should(await subject.of(PROJECT)).eql(fresh);
    should(reads).equal(2);
  });

  it('should not let a read that began before Asks changed throw away the newer answer when it fails late', async () => {
    // Arrange: the first read of Asks is held in flight, and fails only once it is let go
    const begun = deferred();
    const held = deferred();
    let reads = 0;
    const subject = new OwnerAsksByProject(
      sourceOf(async () => {
        reads += 1;
        if (reads === 1) {
          begun.resolve();
          await held.promise;
          throw new Error('Asks is down');
        }
        return [raised('A2', 'lead')];
      }),
    );

    // Act: the change lands while that read is in flight, and a newer read answers
    const stale = subject.of(PROJECT);
    await begun.promise;
    subject.invalidate();
    const fresh = await subject.of(PROJECT);
    held.resolve();

    // Assert: the first caller is told; the newer answer stays, and nothing is read a third time
    let failure: unknown;
    await stale.catch((error: unknown) => (failure = error));
    should(failure).be.instanceOf(Error).and.have.property('message', 'Asks is down');
    should(await subject.of(PROJECT)).eql(fresh);
    should(reads).equal(2);
  });
});
