import type { DbResult, Mutation, MutationAnswer } from '@ferretry/kernel/worker-db';
import { err } from '@ferretry/std';
import type { SendProof, TranslatorInput, TranslatorOutput, UnifiedRecord } from '../../../../contract/index.ts';
import { createTailLogWriter, type BatchLimits } from '../../../../daemon/lib/tail-log/writer.ts';
import { clock, ferret, logRows, sqliteDouble } from '../tail-log/support.ts';
import { literalMasker } from './masking.ts';

export const subject = (output: (input: TranslatorInput<never>) => Partial<TranslatorOutput>, limits?: BatchLimits) => {
  const db = sqliteDouble();
  const time = clock();
  /**
   * `replies`: the next `n` batches that carry a row are COMMITTED, and then their reply is lost (a timeout): the writer retries, and is told `replayed`.
   * `poison`: an entry whose body holds this text cannot be BUILT (its id is made one no batch can digest, below the runtime's own id
   * boundary), so the writer answers it `unstorable`. `throwMutate` / `throwRead`: the next n calls of the STORE throw, as a worker that
   * is gone would (nothing was written by a throwing mutate); the writer must answer a failure and a later try must succeed.
   */
  const lose = {
    replies: 0,
    checkpoints: 0,
    heads: 0,
    poison: undefined as string | undefined,
    throwMutate: 0,
    throwRead: 0,
  };
  const lossy = {
    read: (async (sql, params) => {
      if (lose.throwRead > 0) {
        lose.throwRead -= 1;
        throw new Error('the store is gone');
      }
      if (lose.heads > 0 && sql.startsWith('SELECT epoch, v')) {
        lose.heads -= 1;
        return err({ kind: 'timeout' });
      }
      return db.read(sql, params);
    }) as typeof db.read,
    mutate: async (mutation: Mutation): Promise<DbResult<MutationAnswer>> => {
      if (lose.throwMutate > 0) {
        lose.throwMutate -= 1;
        throw new Error('the store is gone');
      }
      const answer = await db.mutate(mutation);
      if (
        lose.replies > 0 &&
        mutation.request.requestId.startsWith('tail-') &&
        !mutation.request.requestId.includes('checkpoint')
      ) {
        lose.replies -= 1;
        // The commit is real; only this ONE answer is lost (the receipt answers the retry `replayed`).
        return err({ kind: 'timeout' });
      }
      return answer;
    },
  };
  const rebuildWriter = () =>
    createTailLogWriter({
      db: lossy,
      clock: { after: time.after, sleep: async () => undefined },
      limits: limits ?? { events: 1, bytes: 1 << 20, delayMs: 100 },
    });
  let writer = rebuildWriter();
  const log = {
    head: ((...args) => writer.head(...args)) as typeof writer.head,
    append: ((entry, group) =>
      writer.append(
        lose.poison !== undefined && entry.body.includes(lose.poison)
          ? { ...entry, recordId: `${entry.recordId}\ud800` }
          : entry,
        group,
      )) as typeof writer.append,
    checkpoint: async (saved: Parameters<typeof writer.checkpoint>[0]) => {
      if (lose.checkpoints <= 0) return writer.checkpoint(saved);
      lose.checkpoints -= 1;
      return err<{ kind: 'failed'; message: string }>({ kind: 'failed', message: 'disk' });
    },
  };
  const deps = {
    ferret: ferret('oak'),
    boot: 'first',
    clock: time,
    log,
    masker: literalMasker(),
    channel: { deliver: async () => ({ result: 'refused' as const, reason: 'invented' }) },
    translator: {
      harness: 'invented',
      translate: (input: TranslatorInput<never>): TranslatorOutput => ({
        records: [],
        registers: [],
        gaps: [],
        proofs: [],
        cursor: 'position',
        consumed: 1,
        ...output(input),
      }),
    },
  };
  return {
    db,
    lose,
    deps,
    time,
    restart: async () => {
      await writer.stop();
      writer = rebuildWriter();
    },
  };
};

export const user = (n: number): UnifiedRecord => ({ recordId: `u${n}`, kind: 'user', text: `say ${n}` });
export const proofOf = (n: number): SendProof => ({ key: `k${n}`, recordId: `u${n}`, via: 'transcript' });
export const ids = (rig: ReturnType<typeof subject>, prefix: string): string[] =>
  logRows(rig.db)
    .map(row => row.record_id)
    .filter(id => id.startsWith(prefix));
