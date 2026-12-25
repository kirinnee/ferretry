/**
 * The Warden's one question to a model about a quiet ferret (`stuck-judge.ts`): the sweep's own Jev guard, redaction, cap
 * and back-off, applied to ONE yes/no. It lives beside the sweep, not in it, because the liveness tick asks it between
 * sweeps, outside the sweep's exclusive section; only {@link WardenStuckAsker.note} writes state, and its caller holds
 * that section.
 */

import type { JevJudgement, TriageDecision } from './jev.ts';
import { parseStoredWardenConfig } from './config.ts';
import { jevHeldBy } from './jev-memory.ts';
import type { SpendStopDay } from './spend-stop.ts';
import { parseWardenRuntimeState } from './state.ts';
import { STUCK_QUESTION, type StuckLook, type StuckVerdict, stuckSnapshot, stuckVerdict } from './stuck-judge.ts';
import type { WardenSweepPorts } from './sweep.ts';
import {
  guardBackingOff,
  guardHealthAfter,
  jevUsdThisHour,
  jevWithinBudget,
  recordGuardDecision,
  recordJevSpend,
  redactTriageSnapshot,
  triageDayFor,
} from './triage.ts';

/** How many of the one small question the Warden asks in an hour (the same budget class as `decisions.ts`); past it the question is held. */
const STUCK_QUESTIONS_PER_HOUR = 60;

/** What the sweep's ports give the question: the guard, the redactor, the settings and state, the journal, the clock. */
export type StuckAskerPorts = Pick<
  WardenSweepPorts,
  'guard' | 'redactor' | 'config' | 'state' | 'journal' | 'nowMs' | 'investigationsHeld' | 'jevHeld'
> & {
  /** This question's own hour (sliding, in memory like `decisions.ts`'s): unset, no hourly limit is applied. */
  readonly stuckBudget?: { take(limit: number): boolean };
};

export interface StuckAnswer {
  readonly verdict: StuckVerdict;
  /** What came back, when a call was made: hand it to {@link WardenStuckAsker.note}. */
  readonly judgement?: JevJudgement;
}

export class WardenStuckAsker {
  constructor(private readonly ports: StuckAskerPorts) {}

  /** Held because the daemon itself is busy: ONE log line (the ladder's own pause keeps it from repeating) so the owner can find why Jev was not asked. */
  private heldAnswer(look: StuckLook, why: 'busy' | 'hourly' = 'busy'): StuckAnswer {
    this.ports.journal.record('fleet.warden_jev_held', {
      sessionId: look.sessionId,
      kind: 'reflex_quiet',
      why,
    });
    return { verdict: 'unavailable' };
  }

  /**
   * Ask once. NO call — the verdict is `unavailable` — when the daemon itself is late or out of memory (load, a processor stall or the disk do not hold this one small question), the Warden or its Jev
   * layer is off, the day's or hour's cap is spent, or a provider back-off still runs; with no key the kernel answers `not_set` and nothing leaves the
   * machine. What is asked is redacted first: text that cannot be scrubbed is not sent (`unsure`).
   */
  async ask(look: StuckLook): Promise<StuckAnswer> {
    if (jevHeldBy(this.ports)) return this.heldAnswer(look);
    const config = parseStoredWardenConfig(await this.ports.config.read()).config;
    const nowMs = this.ports.nowMs();
    const state = parseWardenRuntimeState(await this.ports.state.read());
    if (
      !config.enabled ||
      !config.layers.jev ||
      !jevWithinBudget(triageDayFor(state.triageDay, nowMs), config.caps, nowMs) ||
      guardBackingOff(state.guard ?? {}, nowMs)
    )
      return { verdict: 'unavailable' };
    let snapshot: Awaited<ReturnType<typeof redactTriageSnapshot>>;
    try {
      snapshot = await redactTriageSnapshot(stuckSnapshot(look), this.ports.redactor);
    } catch {
      this.ports.journal.record('fleet.warden_guard_unredacted', { sessionId: look.sessionId, kind: 'reflex_quiet' });
      return { verdict: 'unsure' };
    }
    // Read again: pressure may have risen while the settings, the state and the screen were read.
    if (jevHeldBy(this.ports)) return this.heldAnswer(look);
    // This question's own hourly count, taken just before the call that costs: past it the ferret is judged anew at a later look.
    if (this.ports.stuckBudget?.take(STUCK_QUESTIONS_PER_HOUR) === false) return this.heldAnswer(look, 'hourly');
    const judgement: JevJudgement = await this.ports
      .guard(config.guard)
      .judge({ snapshot, questions: [STUCK_QUESTION] })
      .catch(
        (): JevJudgement => ({
          answers: {},
          model: config.guard.model,
          inputTokens: 0,
          latencyMs: 0,
          failure: { code: 'provider_error' },
        }),
      );
    const verdict = stuckVerdict(judgement, config.guard.threshold);
    this.ports.journal.record('fleet.warden_stuck_asked', {
      sessionId: look.sessionId,
      verdict,
      ...(judgement.failure === undefined ? {} : { failure: judgement.failure.code }),
    });
    return { verdict, judgement };
  }

  /** What the stored day and hour have spent of Jev's dollars, the cap, and the price a call is charged at. Throws when the state cannot be read. */
  async day(): Promise<SpendStopDay> {
    const config = parseStoredWardenConfig(await this.ports.config.read()).config;
    const nowMs = this.ports.nowMs();
    const state = parseWardenRuntimeState(await this.ports.state.read());
    const today = triageDayFor(state.triageDay, nowMs);
    return {
      usd: today.jevUsd,
      hourUsd: jevUsdThisHour(today, nowMs),
      capUsd: config.caps.jevUsdPerDay,
      usdPerMillionInputTokens: config.guard.usdPerMillionInputTokens,
    };
  }

  /** Count what a call of ANOTHER asker (the decision API) cost into the same day's dollars. The caller holds the sweep's exclusive section. */
  async noteSpend(costUsd: number): Promise<void> {
    if (!(costUsd > 0)) return;
    const nowMs = this.ports.nowMs();
    const state = parseWardenRuntimeState(await this.ports.state.read());
    await this.ports.state.write({
      ...state,
      triageDay: recordJevSpend(triageDayFor(state.triageDay, nowMs), costUsd, nowMs),
    });
  }

  /**
   * Count the call into today's spend and the guard's health, as a sweep's own Jev call is (a provider back-off holds
   * every later call; a key that is not set leaves a standing note and no charge). The caller holds the sweep's
   * exclusive section.
   */
  async note(judgement: JevJudgement): Promise<void> {
    const nowMs = this.ports.nowMs();
    const state = parseWardenRuntimeState(await this.ports.state.read());
    const decision: TriageDecision = {
      verdict: 'unsure',
      confidence: 0,
      model: judgement.model,
      inputTokens: judgement.inputTokens,
      latencyMs: judgement.latencyMs,
      ...(judgement.costUsd === undefined ? {} : { costUsd: judgement.costUsd }),
      ...(judgement.failure === undefined ? {} : { failure: judgement.failure }),
    };
    await this.ports.state.write({
      ...state,
      triageDay: recordGuardDecision(
        triageDayFor(state.triageDay, nowMs),
        decision,
        { kind: 'escalate', why: 'failed', confidence: 0 },
        nowMs,
      ),
      guard: guardHealthAfter(state.guard ?? {}, decision, nowMs),
    });
  }
}
