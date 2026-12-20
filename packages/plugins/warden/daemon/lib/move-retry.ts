import type { MoveFailure } from '@ferretry/core-ferrets/contract';
import { autoMoveHoldKey, sessionMemory, withSession, type AutoMoveMemory, type AutoMoveSubject } from './auto-move.ts';
import type { MoveKeep, WardenAutoMovePorts } from './auto-move-service.ts';
import { sweepIntervalMs } from './config.ts';
import type { WardenConfig } from './protocol.ts';

/** Keep Ferrets' typed preflight result across the Warden's throwing move port. */
export class MovePreflightRefusal extends Error {
  constructor(readonly refusal: MoveFailure) {
    super(refusal.reason);
  }
}

/** These refusals can clear on a later look without changing the request. Unknown crashes remain failures. */
export const retryableMoveRefusal = (error: unknown): boolean =>
  error instanceof MovePreflightRefusal &&
  ['keep_changed', 'unusable', 'refused', 'unavailable', 'unknown_agent'].includes(error.refusal.code);

export function retryPending(memory: AutoMoveMemory, subject: AutoMoveSubject, nowMs: number): boolean {
  const retry = sessionMemory(memory, subject.id).retry;
  return retry?.key === autoMoveHoldKey(subject, 'retry') && nowMs < retry.after;
}

export function retryLater(
  memory: AutoMoveMemory,
  subject: AutoMoveSubject,
  nowMs: number,
  config: WardenConfig,
): AutoMoveMemory {
  return withSession(memory, subject.id, entry => ({
    ...entry,
    held: autoMoveHoldKey(subject, 'retry'),
    retry: { key: autoMoveHoldKey(subject, 'retry'), after: nowMs + sweepIntervalMs(config) },
  }));
}

/** A failed launch read is retryable; three consecutive looks tell the lead (or the owner's quiet list) once. */
export async function readMoveLaunch(
  ports: Pick<WardenAutoMovePorts, 'launchOf' | 'lead'>,
  subject: AutoMoveSubject,
  memory: AutoMoveMemory,
  nowMs: number,
): Promise<{ readonly launch?: MoveKeep; readonly memory: AutoMoveMemory }> {
  const launch = await ports.launchOf(subject.id).catch(() => undefined);
  const previous = sessionMemory(memory, subject.id).launchReadHold;
  if (launch !== undefined) {
    if (previous === undefined) return { launch, memory };
    return { launch, memory: withSession(memory, subject.id, ({ launchReadHold: _hold, ...entry }) => entry) };
  }
  const key = autoMoveHoldKey(subject, 'launch_unread');
  const hold =
    previous?.key === key
      ? { ...previous, looks: Math.min(3, previous.looks + 1) }
      : { key, looks: 1, since: nowMs, told: false };
  if (hold.looks >= 3 && !hold.told && ports.lead !== undefined) {
    const result = await ports
      .lead({
        sessionId: subject.id,
        causeKey: key + ':' + hold.since,
        cause: {
          kind: 'cannot_move',
          from: subject.agent,
          because: 'its login needs a move',
          why: {
            code: 'unexpected',
            reason:
              'Its current model and effort could not be read for three checks. It stays where it is; the Warden checks again.',
          },
        },
      })
      .catch(() => undefined);
    hold.told = result !== undefined && result !== 'unsent';
  }
  return { memory: withSession(memory, subject.id, entry => ({ ...entry, launchReadHold: hold })) };
}
