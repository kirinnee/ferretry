/**
 * THE RECEIPT IS WRITTEN WITH THE ANSWER, IN ONE WRITE. The answer and its receipt live in the same document
 * (`agenda.json`), committed by the one atomic write the repository already makes, so there is no instant at which a
 * crash leaves the answer applied and the receipt missing. These tests run the real file repository and kill the write.
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { FileAgendaLedgerRepository } from '../../../../daemon/adapters/agenda/file-agenda-ledger-repository.ts';
import type { StateAgendaFiles } from '../../../../daemon/adapters/agenda/state-agenda-files.ts';
import { NO_AGENDA_VERSIONS } from '../../../../daemon/lib/agenda/index.ts';
import { RequestIdReusedError } from '../../../../daemon/lib/agenda/request-receipts.ts';
import { AgendaService } from '../../../../daemon/lib/agenda/service.ts';
import { agendaFilePath, agendaFilesAt, recordingRuntime } from '../../../support/daemon/agenda-state.ts';

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map(async home => await rm(home, { recursive: true, force: true })));
});

const FERRET = { kind: 'agent', sessionId: 'session-1', name: null } as const;
const HUMAN = { kind: 'human' } as const;
const KEY = 'a'.repeat(64);
const RAISE = {
  source: 'agent-raised' as const,
  sourceRef: null,
  subject: 'Choose deployment region',
  why: 'The rollout is blocked.',
  premise: 'A rollout is ready.',
  context: 'It cannot start until a region is chosen.',
  howToResolve: 'Choose a region.',
  ask: { kind: 'multiple-choice' as const, options: [{ label: 'eu' }, { label: 'us' }] },
};
const EU = { kind: 'multiple-choice' as const, choice: 'eu' };

/** A daemon over `home`: a repository on the real state port, `fails` deciding which `agenda.json` writes are killed. */
function daemon(home: string, fails: { next: boolean } = { next: false }) {
  const real = agendaFilesAt(home);
  const files = new Proxy(real, {
    get(target, property) {
      if (property !== 'writeAtomic') return Reflect.get(target, property, target) as unknown;
      return async (sessionId: string, name: string, text: string) => {
        if (name === 'agenda.json' && fails.next) {
          fails.next = false;
          throw new Error('the process died before the rename');
        }
        await target.writeAtomic(sessionId, name, text);
      };
    },
  }) as StateAgendaFiles;
  const ids = { last: 0 };
  const uniqueId = (): string => {
    ids.last += 1;
    return `id-${String(ids.last)}`;
  };
  const repository = new FileAgendaLedgerRepository(files, uniqueId, NO_AGENDA_VERSIONS, recordingRuntime().runtime);
  const agenda = new AgendaService(
    repository,
    { now: () => '2026-12-03T10:00:00.000Z' },
    { has: async sessionId => sessionId === 'session-1' },
    { raised: async () => undefined },
  );
  return { agenda };
}

async function start() {
  const home = await mkdtemp(join(tmpdir(), 'ferretry-receipts-'));
  homes.push(home);
  const fails = { next: false };
  const first = daemon(home, fails);
  const raised = await first.agenda.raise('session-1', RAISE, FERRET);
  if (!raised.ok) throw new Error('the ask must raise');
  const document = async () =>
    JSON.parse(await readFile(agendaFilePath(home, 'session-1', 'agenda.json'), 'utf8')) as {
      requests?: { id: string }[];
      entries: { item: { ownerAnswer?: unknown } }[];
    };
  return { home, fails, first, document };
}

const stamp = (id: string, key = KEY) => ({ id, key });

describe('a human answer and its receipt', () => {
  it('should reach the disk together, in the one agenda document', async () => {
    // Arrange
    const { first, document } = await start();
    const answered = async () => await first.agenda.answer('session-1', 'A1' as never, EU, HUMAN);

    // Act
    await first.agenda.once('session-1', stamp('r-1'), answered, answered);

    // Assert
    const written = await document();
    should(written.entries[0]?.item.ownerAnswer).not.be.undefined();
    should((written.requests ?? []).map(each => each.id)).deepEqual(['r-1']);
  });

  it('should leave NEITHER the answer nor the receipt when the write dies, so the resend applies it once', async () => {
    // Arrange — the process dies as the answer is written
    const { home, fails, first, document } = await start();
    const answer = async (service: AgendaService) => await service.answer('session-1', 'A1' as never, EU, HUMAN);
    fails.next = true;

    // Act — the first try is lost
    await first.agenda
      .once(
        'session-1',
        stamp('r-1'),
        async () => await answer(first.agenda),
        async () => await answer(first.agenda),
      )
      .catch(() => undefined);
    const lost = await document();

    // Assert — no answer, no receipt: there is no half
    should(lost.entries[0]?.item.ownerAnswer).be.undefined();
    should(lost.requests).be.undefined();

    // Act — the daemon restarts and the phone sends the same request again
    const restarted = daemon(home);
    let applied = 0;
    const resent = await restarted.agenda.once(
      'session-1',
      stamp('r-1'),
      async () => {
        applied += 1;
        return await answer(restarted.agenda);
      },
      async () => await answer(restarted.agenda),
    );

    // Assert — applied exactly once, with its receipt in the same document
    should(applied).equal(1);
    should(resent.ok).be.true();
    const written = await document();
    should(written.entries[0]?.item.ownerAnswer).not.be.undefined();
    should((written.requests ?? []).map(each => each.id)).deepEqual(['r-1']);
  });

  it('should be remembered across a restart: the resend is answered, never applied', async () => {
    // Arrange — applied, then the daemon restarts
    const { home, first } = await start();
    await first.agenda.once(
      'session-1',
      stamp('r-1'),
      async () => await first.agenda.answer('session-1', 'A1' as never, EU, HUMAN),
      async () => await first.agenda.answer('session-1', 'A1' as never, EU, HUMAN),
    );
    const restarted = daemon(home);

    // Act
    let applied = 0;
    let replayed = 0;
    await restarted.agenda.once(
      'session-1',
      stamp('r-1'),
      async () => {
        applied += 1;
        return undefined;
      },
      async () => {
        replayed += 1;
        return undefined;
      },
    );
    const reused = restarted.agenda.once(
      'session-1',
      stamp('r-1', 'b'.repeat(64)),
      async () => undefined,
      async () => undefined,
    );

    // Assert
    should([applied, replayed]).deepEqual([0, 1]);
    await should(reused).be.rejectedWith(RequestIdReusedError);
  });

  it('should remember an id spelled like a property of every object, across a restart', async () => {
    for (const id of ['__proto__', 'constructor', 'toString']) {
      // Arrange — applied under the id, then the daemon restarts
      const { home, first } = await start();
      await first.agenda.once(
        'session-1',
        stamp(id),
        async () => await first.agenda.answer('session-1', 'A1' as never, EU, HUMAN),
        async () => undefined,
      );
      const restarted = daemon(home);
      let applied = 0;
      let replayed = 0;

      // Act
      await restarted.agenda.once(
        'session-1',
        stamp(id),
        async () => {
          applied += 1;
          return undefined;
        },
        async () => {
          replayed += 1;
          return undefined;
        },
      );
      const reused = restarted.agenda.once(
        'session-1',
        stamp(id, 'b'.repeat(64)),
        async () => undefined,
        async () => undefined,
      );

      // Assert — the id found its receipt: replayed, and refused for another request
      should([id, applied, replayed]).deepEqual([id, 0, 1]);
      await should(reused).be.rejectedWith(RequestIdReusedError);
    }
  });

  it('should keep a receipt for no answer that did not change the board', async () => {
    // Arrange
    const { first, document } = await start();

    // Act — the item the answer names is not there
    await first.agenda.once(
      'session-1',
      stamp('r-1'),
      async () => await first.agenda.answer('session-1', 'A9' as never, EU, HUMAN),
      async () => undefined,
    );

    // Assert
    should((await document()).requests).be.undefined();
  });
});
