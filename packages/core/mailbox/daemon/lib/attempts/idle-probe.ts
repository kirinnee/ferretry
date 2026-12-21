import type { FerretHarness, RunnerPaneObservation } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';

const idle = (seen: RunnerPaneObservation): boolean =>
  seen.alive &&
  !seen.dead &&
  seen.promptReady &&
  !seen.activeWork &&
  seen.blockingPrompt === undefined &&
  seen.startupParked !== true;

/** The overflow barrier needs a whole empty queue, rather than absence of one candidate's words. */
export async function emptyIdle(
  bound: Pick<FerretHarness, 'processIdentity' | 'observe'>,
  processIdentity: string,
  now: () => Instant,
): Promise<{ readonly processIdentity: string; readonly at: Instant; readonly queueEmpty: true } | undefined> {
  try {
    if ((await bound.processIdentity?.()) !== processIdentity) return undefined;
    const before = await bound.observe?.();
    if (before?.ok !== true || !idle(before.value) || before.value.queueEmpty !== true) return undefined;
    const after = await bound.observe?.();
    if (
      after?.ok !== true ||
      !idle(after.value) ||
      after.value.queueEmpty !== true ||
      (await bound.processIdentity?.()) !== processIdentity
    )
      return undefined;
    return { processIdentity, at: now(), queueEmpty: true };
  } catch {
    return undefined;
  }
}

/**
 * Read-only positive absence for the OLD candidate's actual outbound words, not its masked fingerprint.
 * The caller asks once per idle boundary and before the new hand; this starts no timer or poll.
 * Identity and readiness must survive the read, so a stop/resume or a new turn invalidates the whole look.
 */
export async function idleFacts(
  bound: Pick<FerretHarness, 'processIdentity' | 'observe' | 'heldAt'>,
  processIdentity: string,
  candidates: readonly { readonly sendId: string; readonly text?: string }[],
  now: () => Instant,
): Promise<readonly { readonly sendId: string; readonly at: Instant }[]> {
  try {
    if ((await bound.processIdentity?.()) !== processIdentity) return [];
    const before = await bound.observe?.();
    if (before?.ok !== true || !idle(before.value)) return [];
    const absence = new Map<string, boolean>();
    const cleared: string[] = [];
    for (const candidate of candidates) {
      if (candidate.text === undefined) continue;
      let absent = absence.get(candidate.text);
      if (absent === undefined) {
        const held = await bound.heldAt?.(candidate.text);
        absent = held?.ok === true && held.value === undefined;
        absence.set(candidate.text, absent);
      }
      if (absent) cleared.push(candidate.sendId);
    }
    const after = await bound.observe?.();
    if (after?.ok !== true || !idle(after.value) || (await bound.processIdentity?.()) !== processIdentity) return [];
    const at = now();
    return cleared.map(sendId => ({ sendId, at }));
  } catch {
    return [];
  }
}
