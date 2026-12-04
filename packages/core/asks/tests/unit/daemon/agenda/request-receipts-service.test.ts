/**
 * THE RECEIPT CHECK NEVER LETS A SECOND APPLY THROUGH. A receipt that cannot be read is not "no receipt", and the
 * check made before the write is made again inside it, so an arrival that read the board earlier applies nothing a
 * twin has applied since.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AgendaLedger,
  type AgendaLedgerRepository,
  type AgendaMutation,
  AgendaService,
} from '../../../../daemon/lib/agenda/index.ts';
import { REQUEST_RECEIPT_LIFETIME_MS, RequestIdReusedError } from '../../../../daemon/lib/agenda/request-receipts.ts';
import { FakeLedgerRepository } from '../routes/support.ts';

const AT = '2026-12-03T10:00:00.000Z';
const KEY = 'a'.repeat(64);
const FERRET = { kind: 'agent', sessionId: 's1', name: null } as const;
const HUMAN = { kind: 'human' } as const;
const EU = { kind: 'multiple-choice' as const, choice: 'eu' };
const RAISE = {
  source: 'agent-raised' as const,
  sourceRef: null,
  subject: 'Choose region',
  why: 'Blocked.',
  premise: 'Ready.',
  context: 'Needs a region.',
  howToResolve: 'Choose.',
  ask: { kind: 'multiple-choice' as const, options: [{ label: 'eu' }, { label: 'us' }] },
};

/** A repository whose next read can fail, and whose reads can be served from an older copy of the board. */
class Unreliable implements AgendaLedgerRepository {
  failNextRead = false;
  stale: { ledger: AgendaLedger | null } | undefined;
  constructor(private readonly inner: FakeLedgerRepository) {}

  async read(_sessionId: string): Promise<AgendaLedger | null> {
    if (this.failNextRead) {
      this.failNextRead = false;
      throw new Error('the board could not be read');
    }
    if (this.stale !== undefined) return this.stale.ledger;
    return await this.inner.read();
  }

  async transact(sessionId: string, apply: (current: AgendaLedger | null) => AgendaMutation): Promise<AgendaMutation> {
    return await this.inner.transact(sessionId, apply);
  }
}

function service(repository: AgendaLedgerRepository, now: { at: string } = { at: AT }) {
  return new AgendaService(
    repository,
    { now: () => now.at },
    { has: async sessionId => sessionId === 's1' },
    { raised: async () => undefined },
  );
}

const stamp = (id: string, key = KEY) => ({ id, key });

async function world() {
  const inner = new FakeLedgerRepository();
  const repository = new Unreliable(inner);
  const clock = { at: AT };
  const agenda = service(repository, clock);
  await agenda.raise('s1', RAISE, FERRET);
  const answer = async (using: AgendaService = agenda) => await using.answer('s1', 'A1' as never, EU, HUMAN);
  return { inner, repository, clock, agenda, answer };
}

describe('a receipt that cannot be read', () => {
  it('should apply nothing: the read failure propagates, a ferret reply in between never lets it apply twice', async () => {
    // Arrange — applied; the response is lost; the ferret replies (the first-answer guard lifts)
    const { repository, agenda, answer } = await world();
    await agenda.once('s1', stamp('r-1'), answer, answer);
    await agenda.edit('s1', 'A1' as never, { questionAnswer: 'eu it is' }, FERRET);
    const afterReply = await agenda.list('s1');
    let applied = 0;

    // Act — the resend finds the board unreadable
    repository.failNextRead = true;
    const resent = agenda.once(
      's1',
      stamp('r-1'),
      async () => {
        applied += 1;
        return await answer();
      },
      answer,
    );

    // Assert
    await should(resent).be.rejectedWith('the board could not be read');
    should(applied).equal(0);
    should(await agenda.list('s1')).deepEqual(afterReply);

    // Act — the board reads again: the resend is the replay it always was
    let replayed = 0;
    await agenda.once(
      's1',
      stamp('r-1'),
      async () => {
        applied += 1;
        return await answer();
      },
      async () => {
        replayed += 1;
        return undefined as never;
      },
    );
    should([applied, replayed]).deepEqual([0, 1]);
  });
});

describe('the receipt check inside the write', () => {
  it('should refuse a request a twin applied after this one read the board, and replay it', async () => {
    // Arrange — this arrival read the board BEFORE the twin applied the request; the ferret then replied
    const { inner, agenda, answer } = await world();
    const before = await inner.read();
    await agenda.once('s1', stamp('r-1'), answer, answer);
    await agenda.edit('s1', 'A1' as never, { questionAnswer: 'eu it is' }, FERRET);
    const afterReply = await agenda.list('s1');
    const other = new Unreliable(inner);
    other.stale = { ledger: before };
    const late = service(other);
    let replayed = 0;

    // Act
    await late.once(
      's1',
      stamp('r-1'),
      async () => await late.answer('s1', 'A1' as never, EU, HUMAN),
      async () => {
        replayed += 1;
        return undefined as never;
      },
    );

    // Assert — the write refused: the board is exactly as the ferret's reply left it
    should(replayed).equal(1);
    should(await agenda.list('s1')).deepEqual(afterReply);
  });

  it('should name a reuse, not a replay, when the twin applied the id for another request', async () => {
    // Arrange
    const { inner, agenda, answer } = await world();
    const before = await inner.read();
    await agenda.once('s1', stamp('r-1'), answer, answer);
    const other = new Unreliable(inner);
    other.stale = { ledger: before };
    const late = service(other);

    // Act
    const reused = late.once(
      's1',
      stamp('r-1', 'b'.repeat(64)),
      async () => await late.answer('s1', 'A1' as never, EU, HUMAN),
      async () => undefined as never,
    );

    // Assert
    await should(reused).be.rejectedWith(RequestIdReusedError);
  });
});

describe('a receipt older than its age', () => {
  it('should be looked up as no receipt: a quiet board treats the id as a new answer', async () => {
    // Arrange — nothing was written for a week
    const { clock, agenda, answer } = await world();
    await agenda.once('s1', stamp('r-1'), answer, answer);
    clock.at = new Date(Date.parse(AT) + REQUEST_RECEIPT_LIFETIME_MS + 1).toISOString();
    let applied = 0;

    // Act
    await agenda.once(
      's1',
      stamp('r-1', 'b'.repeat(64)),
      async () => {
        applied += 1;
        return undefined;
      },
      async () => undefined,
    );

    // Assert — the old receipt is not read: neither a replay nor a reuse
    should(applied).equal(1);
  });
});
