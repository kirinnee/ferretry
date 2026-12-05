import { afterEach, beforeEach, describe, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { FileAgendaLedgerRepository } from '../../../../daemon/adapters/agenda/file-agenda-ledger-repository.ts';
import { SqliteAgendaVersionStore } from '../../../../daemon/adapters/agenda/sqlite-agenda-versions.ts';
import {
  type AgendaCommand,
  type AgendaLedger,
  type AgendaMutation,
  applyAgendaCommandToSession,
} from '../../../../daemon/lib/agenda/state-machine.ts';
import { type AgendaVersionDraft, versionDrafts } from '../../../../daemon/lib/agenda/versions.ts';
import { agendaFilesAt, asksStateAt } from '../../../support/daemon/agenda-state.ts';

const SESSION = 'session-1';
const AT = '2026-07-30T10:00:00.000Z';
const AGENT = { kind: 'agent' as const, sessionId: SESSION, name: 'Ada' };
const HUMAN = { kind: 'human' as const };
const request = (n: number) =>
  ({
    source: 'agent-raised',
    sourceRef: null,
    subject: `Question ${String(n)}?`,
    why: 'The release waits.',
    context: 'Choose a region.',
    premise: 'A release is ready.',
    howToResolve: 'Answer.',
    ask: { kind: 'open-question' },
  }) as const;
type Timeless<T> = T extends unknown ? Omit<T, 'at'> : never;
const ok = (mutation: AgendaMutation): Extract<AgendaMutation, { ok: true }> => {
  if (!mutation.ok) throw new Error(mutation.error.message);
  return mutation;
};

describe('versions of only the agenda items a change touched', () => {
  it('should make no version for an item that holds the same words in another key order', () => {
    // Arrange: an item as the disk gives it back (keys in file order) and the board's same item rebuilt in memory
    const raised = ok(
      applyAgendaCommandToSession(null, SESSION, { action: 'raise', actor: AGENT, request: request(0), at: AT }),
    );
    const reversed = (value: object): object =>
      Object.fromEntries(Object.entries(value).reverse()) as Record<string, unknown>;
    const reordered = {
      ...raised,
      ledger: {
        ...raised.ledger,
        entries: raised.ledger.entries.map(entry => ({ ...entry, item: reversed(entry.item) }) as typeof entry),
      },
    };

    // Act
    const drafts = versionDrafts(raised.ledger, reordered, 'ferret');

    // Assert
    should(drafts).have.length(0);
  });

  describe('through the file repository', () => {
    let root: string;
    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'agenda-touched-'));
    });
    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it('should record one version for a raise and one for a close, however many closed items the agenda holds', async () => {
      // Arrange
      const backing = new SqliteAgendaVersionStore(asksStateAt(root));
      const recorded: AgendaVersionDraft[][] = [];
      let ids = 0;
      const repository = new FileAgendaLedgerRepository(
        agendaFilesAt(root),
        () => `id-${String(++ids)}`,
        {
          record: async (session, drafts) => {
            recorded.push([...drafts]);
            await backing.record(session, drafts);
          },
          discard: (session, drafts) => backing.discard(session, drafts),
          list: (session, id) => backing.list(session, id),
          get: (session, id, version) => backing.get(session, id, version),
          conversation: (session, id, version) => backing.conversation(session, id, version),
        },
        { now: () => Date.parse(AT), warn: () => undefined },
      );
      const save = async (command: Timeless<AgendaCommand>) =>
        ok(
          await repository.transact(SESSION, (current: AgendaLedger | null) =>
            applyAgendaCommandToSession(current, SESSION, { ...command, at: AT } as AgendaCommand),
          ),
        );
      const cycle = async (n: number) => {
        const raised = await save({ action: 'raise', actor: AGENT, request: request(n) });
        const id = raised.item?.id ?? '';
        await save({
          action: 'answer',
          actor: HUMAN,
          id,
          response: { kind: 'open-question', answer: 'ok' },
        });
        await save({ action: 'resolve', actor: AGENT, id } as Timeless<AgendaCommand>);
      };
      for (let n = 0; n < 8; n += 1) await cycle(n);
      recorded.length = 0;

      // Act: one more raise and close on an agenda that already holds eight closed items
      await cycle(8);

      // Assert: three changes (raise, answer, close) of one item each, not one per closed item
      should(recorded.map(drafts => drafts.length)).deepEqual([1, 1, 1]);
    }, 60_000);
  });
});
