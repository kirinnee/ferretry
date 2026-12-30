import {
  type DbResult,
  type Mutation,
  type MutationAnswer,
  SELF_CALLER,
  type SnapshotWorkerDb,
  requestDigest,
} from '@ferretry/kernel/worker-db';
import { type Plan, planAskRow } from '../../lib/store/queries.ts';
import { type AsksStorePort, type RequestSeen, unwrap } from '../../lib/store/ports.ts';
import { START_TRIES } from '../../lib/store/outbox-tries.ts';
import type { AskDb } from '../../lib/store/rows.ts';
import type { AskId } from '../../../contract/v2/index.ts';
import { withActs } from '../../lib/hung/with-acts.ts';

/** The thin end over the worker: every call is one message, deadline-bound, answering a typed failure. */
export class AsksStore implements AsksStorePort {
  constructor(
    readonly db: SnapshotWorkerDb,
    /** Told of each ask that a committed write moved beside the one it was about: an item whose act was answered, a question that came onto an item. */
    private readonly moved: (ask: AskId) => void = () => {},
    /**
     * Told AFTER a commit that really wrote at least one outbox row (never inside the transaction, never on a replay): the delivery
     * is due now, not at the next tick of the drain job. It is a wake-up only, so a throw here never turns a stored write into an error.
     */
    private readonly wrote: () => void = () => {},
  ) {}

  /** The store's write counter: the last `changes` version (every committed write counts). */
  async version(): Promise<number> {
    const rows = unwrap(
      await this.db.read<{ v: number }>(
        "SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'changes'), 0) AS v",
      ),
    );
    return rows[0]?.v ?? 0;
  }

  /** The next machine-wide ask number. A gap (a crash, a replay) is safe; a reuse never happens. */
  async nextId(): Promise<number> {
    const done = unwrap(
      await this.db.mutate({
        request: {
          caller: SELF_CALLER,
          requestId: `ask-id:${crypto.randomUUID()}`,
          digest: requestDigest('ask-id'),
          result: '{}',
        },
        statements: [
          { sql: "UPDATE counters SET value = value + 1 WHERE name = 'ask-id' RETURNING value", returning: true },
        ],
      }),
    );
    return (done.statements[0]?.rows?.[0] as { value: number } | undefined)?.value as number;
  }

  /** A fresh owner-order number, above every act so far: the barrier a consumer holds its undated decisions behind. */
  async barrier(): Promise<number> {
    const done = unwrap(
      await this.db.mutate({
        request: {
          caller: SELF_CALLER,
          requestId: `barrier:${crypto.randomUUID()}`,
          digest: requestDigest('barrier'),
          result: '{}',
        },
        statements: [
          { sql: "UPDATE counters SET value = value + 1 WHERE name = 'owner-seq' RETURNING value", returning: true },
        ],
      }),
    );
    return (done.statements[0]?.rows?.[0] as { value: number } | undefined)?.value as number;
  }

  /** What `(actor, requestId)` already did, if anything: a retry is answered from here before any other work. */
  async seen(actor: string, requestId: string): Promise<RequestSeen | undefined> {
    const rows = unwrap(
      await this.db.read<RequestSeen>(
        'SELECT digest, result FROM requests WHERE caller = ? AND request_id = ? LIMIT 1',
        [actor, requestId],
      ),
    );
    return rows[0];
  }

  async ask(id: number): Promise<AskDb | undefined> {
    return await this.one<AskDb>(planAskRow(id));
  }

  /** The ask a raise key names for this raiser (one row: the key ledger is unique per `(raiser, key)`). */
  async keyed(raiser: string, raiseKey: string): Promise<AskDb | undefined> {
    return unwrap(
      await this.db.read<AskDb>(
        'SELECT a.* FROM raise_keys k JOIN asks a ON a.id = k.ask_id WHERE k.raiser = ? AND k.raise_key = ? LIMIT 1',
        [raiser, raiseKey],
      ),
    )[0];
  }

  async rows<Row>(plan: Plan): Promise<readonly Row[]> {
    return unwrap(
      await this.db.page<Row>(
        plan.sql,
        plan.params,
        plan.deadlineMs === undefined ? undefined : { deadlineMs: plan.deadlineMs },
      ),
    );
  }

  async one<Row>(plan: Plan): Promise<Row | undefined> {
    return unwrap(await this.db.read<Row>(plan.sql, plan.params))[0];
  }

  async together(plans: readonly Plan[]): Promise<readonly (readonly unknown[])[]> {
    return unwrap(await this.db.readTx(plans.map(plan => ({ sql: plan.sql, params: plan.params, shape: 'point' }))));
  }

  /** See {@link AsksStorePort.reviveLostAnswers}: one guarded UPDATE of the outbox, no schema change, recorded as the store's own write. */
  async reviveLostAnswers(notBefore: string): Promise<number> {
    // A key of its own per call, as `writeIndex` has: an older build that ran in between gives answers up again, so every start looks. This build gives
    // none up (no limit of tries) and DELETES every row it ends, so a `dead` row is always an older build's.
    const key = `revive-lost-answers:${crypto.randomUUID()}`;
    const done = unwrap(
      await this.db.mutate({
        request: { caller: SELF_CALLER, requestId: key, digest: requestDigest(key), result: '{}' },
        statements: [
          {
            // `json_type` throws on text that is not JSON, so the CASE looks at `json_valid` first: an unreadable payload is left dead.
            sql: `UPDATE outbox SET state = 'pending', attempts = ${START_TRIES}, lease_until = 0
                  WHERE state = 'dead' AND kind = 'deliver'
                    AND CASE WHEN json_valid(payload)
                         THEN json_type(payload, '$.ferret') = 'text' AND json_type(payload, '$.text') = 'text' AND json_extract(payload, '$.hold') IS NOT 1
                         ELSE 0 END
                    AND effect_id IN (SELECT 'deliver:' || answer_id FROM ask_acts WHERE at >= ?)`,
            params: [notBefore],
          },
        ],
      }),
    );
    return done.statements[0]?.changes ?? 0;
  }

  /** One short transaction of the search index's job: the store's own write, stamped as such, whose failure is `unavailable`. */
  async writeIndex(
    statements: readonly { readonly sql: string; readonly params: readonly unknown[] }[],
  ): Promise<void> {
    const key = `ask-index:${crypto.randomUUID()}`;
    unwrap(
      await this.db.mutate({
        request: { caller: SELF_CALLER, requestId: key, digest: requestDigest({ key }), result: 'null' },
        statements,
      }),
    );
  }

  /** The write is stored: a wake-up that fails costs only the seconds the drain job's own tick would have cost anyway. */
  #wake(): void {
    try {
      this.wrote();
    } catch {
      // Never an error of the act: the outbox row is durable and the drain job's tick is still the net under it.
    }
  }

  /** One transaction. The caller handles `stale` (a guard that missed); every other failure is `unwrap`'s. What it changes among the acts on items goes with it. */
  async commit(mutation: Mutation): Promise<DbResult<MutationAnswer>> {
    const whole = await withActs(mutation, async plans => await this.together(plans));
    const done = await this.db.mutate(whole.mutation);
    if (done.ok && !done.value.replayed) for (const ask of whole.moved) this.moved(ask);
    if (done.ok && !done.value.replayed && (mutation.outbox?.length ?? 0) > 0) this.#wake();
    return done;
  }
}
