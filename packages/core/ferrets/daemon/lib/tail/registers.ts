/**
 * One ferret's registers (FT-7a): the small live objects beside its record log. Only a register's newest value matters.
 * A version is `(boot, n)`: `n` counts that register's changes inside one Tail host start, and a different `boot` means
 * "everything you hold of this register is from a start that is over", so a client takes the new value whole.
 */
import { type Instant, InstantSchema, epochMs } from '@ferretry/std';
import { z } from 'zod';
import type {
  ApprovalAsk,
  PartialValue,
  RegisterName,
  RegisterOp,
  RegisterSnapshot,
  RegisterVersion,
  TurnValue,
  UsageValue,
  Versioned,
} from '../../../contract/index.ts';

export interface RegisterTable {
  /**
   * Applies the changes in order and names the registers whose value actually changed (a repeat of a value is no change).
   * `arrival` is when this evidence reached the Tail: a turn change is dated by the EARLIER of its own stamp and `arrival`
   * (a harness clock that runs ahead must not freeze the turn), and it wins only if that date is not older than the evidence
   * the turn already holds. Time never goes backwards.
   */
  apply(ops: readonly RegisterOp[], arrival: Instant): readonly RegisterName[];
  snapshot(): RegisterSnapshot;
  /** An independent staged copy, retaining versions until the log accepts it. */
  fork(): RegisterTable;
}

/** Whether `a` should replace what a holder has at `b`: another boot always does, the same boot only when counted higher. */
// FT-7b must reject old-boot updates outside an authoritative snapshot.
export const newerVersion = (a: RegisterVersion, b: RegisterVersion): boolean => a.boot !== b.boot || a.n > b.n;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * `restored` is the snapshot a previous boot saved: its values carry over, each one stamped `(boot, 1)` so a client sees
 * one whole snapshot of the new boot. A half-written `partial` does not carry over: its text was still being written by a
 * process that is gone.
 */
export function createRegisterTable(boot: string, restored: RegisterSnapshot = {}): RegisterTable {
  const stamp = <T>(value: T): Versioned<T> => ({ version: { boot, n: 1 }, value });
  const state: RegisterSnapshot = {
    ...(restored.turn === undefined ? {} : { turn: stamp(restored.turn.value) }),
    ...(restored.approvals === undefined ? {} : { approvals: stamp(restored.approvals.value) }),
    ...(restored.usage === undefined ? {} : { usage: stamp(restored.usage.value) }),
  };
  return tableFrom(boot, state, restored.turn?.value.since);
}

/**
 * `evidence` is the time of the newest evidence the turn has taken, kept BESIDE the value and never saved (no format change):
 * `since` is when the state began, what a person reads, and evidence of the same state moves only `evidence`. After a restart
 * it is the restored `since`.
 */
function tableFrom(boot: string, initial: RegisterSnapshot, startEvidence: Instant | undefined): RegisterTable {
  let state = initial;
  let evidence = startEvidence;

  const bump = <T>(held: Versioned<T> | undefined, value: T): Versioned<T> => ({
    version: { boot, n: (held?.version.n ?? 0) + 1 },
    value,
  });

  const applyOne = (op: RegisterOp, arrival: Instant): RegisterName | undefined => {
    switch (op.register) {
      case 'turn': {
        // Dated by the earlier of its own stamp and its arrival; older than what the turn already holds, it changes nothing.
        const dated = epochMs(op.value.since) > epochMs(arrival) ? arrival : op.value.since;
        if (evidence !== undefined && epochMs(dated) < epochMs(evidence)) return undefined;
        evidence = dated;
        const held = state.turn?.value;
        if (held !== undefined && held.state === op.value.state && held.turnId === op.value.turnId) return undefined;
        state = { ...state, turn: bump(state.turn, { ...op.value, since: dated }) };
        return 'turn';
      }
      case 'partial':
        if (same(state.partial?.value, op.value)) return undefined;
        state = { ...state, partial: bump(state.partial, op.value) };
        return 'partial';
      case 'usage':
        if (same(state.usage?.value, op.value)) return undefined;
        state = { ...state, usage: bump(state.usage, op.value) };
        return 'usage';
      case 'approvals': {
        const held = state.approvals?.value ?? [];
        const upserted =
          op.upsert === undefined
            ? held
            : held.some(ask => ask.id === op.upsert?.id)
              ? held.map(ask => (ask.id === op.upsert?.id ? op.upsert : ask))
              : [...held, op.upsert];
        const next = op.remove === undefined ? upserted : upserted.filter(ask => ask.id !== op.remove);
        if (same(held, next)) return undefined;
        state = { ...state, approvals: bump(state.approvals, next) };
        return 'approvals';
      }
    }
  };

  return {
    apply: (ops, arrival) => {
      const changed: RegisterName[] = [];
      for (const op of ops) {
        const name = applyOne(op, arrival);
        if (name !== undefined && !changed.includes(name)) changed.push(name);
      }
      return changed;
    },
    snapshot: () => state,
    fork: () => tableFrom(boot, state, evidence),
  };
}

const versionSchema = z.object({ boot: z.string(), n: z.number().int().nonnegative() });
const versioned = <S extends z.ZodType>(value: S) => z.object({ version: versionSchema, value });
const askSchema: z.ZodType<ApprovalAsk> = z.object({
  id: z.string(),
  kind: z.enum(['command', 'file-change', 'permission', 'user-input']),
  summary: z.string(),
  options: z.array(z.enum(['accept', 'accept-session', 'decline', 'cancel'])),
});
const turnSchema: z.ZodType<TurnValue> = z.object({
  state: z.enum(['idle', 'working', 'waiting_approval', 'compacting', 'stopped', 'exited']),
  turnId: z.string().optional(),
  since: InstantSchema,
});
const usageSchema: z.ZodType<UsageValue> = z.object({
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  at: InstantSchema,
});
const partialSchema: z.ZodType<PartialValue | null> = z.object({ recordId: z.string(), text: z.string() }).nullable();
const snapshotSchema = z.object({
  turn: versioned(turnSchema).optional(),
  partial: versioned(partialSchema).optional(),
  approvals: versioned(z.array(askSchema)).optional(),
  usage: versioned(usageSchema).optional(),
});

/** The text a view row keeps. */
export const savedRegisters = (snapshot: RegisterSnapshot): string => JSON.stringify(snapshot);

/** Reads saved text back; anything that is not a snapshot is an empty one (a tail must start, never refuse to). */
export function parseSavedRegisters(json: string): RegisterSnapshot {
  try {
    const parsed = snapshotSchema.safeParse(JSON.parse(json));
    return parsed.success ? (parsed.data as RegisterSnapshot) : {};
  } catch {
    return {};
  }
}
