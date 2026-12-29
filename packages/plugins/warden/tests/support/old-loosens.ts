/**
 * The Warden's loosening rule as it was BEFORE the sentences were reworded: a frozen copy, used only to prove that the new
 * words hold the same changes in the same order (same count, same position). Do not edit it to follow the code.
 */
import { effectiveDecisionApi, type DecisionApiFile } from '../../contract/decision-config.ts';
import {
  effectiveWardenConfig,
  NOT_ACTIVE_TRIGGERS,
  type WARDEN_AUTO_MOVE_TRIGGERS,
  type WardenConfig,
  type WardenFile,
} from '../../contract/wire.ts';

export function oldDecisionApiLoosens(
  before: DecisionApiFile | undefined,
  after: DecisionApiFile | undefined,
): readonly string[] {
  const was = effectiveDecisionApi(before, true);
  const now = effectiveDecisionApi(after, true);
  const out: string[] = [];
  if (!was.enabled && now.enabled) out.push('the decision API may spend the Jev key');
  if (now.endpoint !== was.endpoint) out.push('the decision API is aimed at another address');
  if (now.model !== was.model || now.cheapModel !== was.cheapModel) out.push('the decision API asks another model');
  if (now.handoffConfidence < was.handoffConfidence) out.push('the decision API answers at a lower confidence');
  if (now.callsPerHour > was.callsPerHour) out.push('more decision API asks an hour are allowed');
  return out;
}

export function oldWardenLoosens(before: WardenFile | undefined, after: WardenFile): readonly string[] {
  const was = effectiveWardenConfig(before ?? {});
  const now = effectiveWardenConfig(after);
  const out: string[] = [];
  if (!was.enabled && now.enabled) out.push('the warden is switched on');
  for (const act of Object.keys(now.mayActAlone) as (keyof WardenConfig['mayActAlone'])[])
    if (!was.mayActAlone[act] && now.mayActAlone[act]) out.push(`the warden may ${act} alone`);
  for (const layer of ['jev', 'llm'] as const)
    if (!was.layers[layer] && now.layers[layer]) out.push(`${layer} triage is switched on`);
  for (const cap of ['jevUsdPerDay', 'investigationUsdPerDay', 'maxInvestigationsPerHour'] as const)
    if (now.caps[cap] > was.caps[cap]) out.push(`the ${cap} cap is raised`);
  for (const act of Object.keys(now.jevActs) as (keyof WardenConfig['jevActs'])[])
    if (now.jevActs[act] < was.jevActs[act]) out.push(`the confidence needed to ${act} is lowered`);
  if (now.guard.threshold < was.guard.threshold) out.push('the guard threshold is lowered');
  if (!was.autoMove.enabled && now.autoMove.enabled) out.push('the warden may move ferrets between logins');
  if (now.autoMove.maxMovesPerHour > was.autoMove.maxMovesPerHour) out.push('more moves per hour are allowed');
  if (now.maxAssignedWardens > was.maxAssignedWardens) out.push('more wardens may run at once');
  if (now.staleAfterMs > was.staleAfterMs)
    out.push(
      `the age at which a usage reading counts as unknown goes up from ${String(was.staleAfterMs)} to ${String(now.staleAfterMs)} ms`,
    );
  out.push(
    ...spendPaceLoosens(was, now),
    ...autoMoveLoosens(was, now),
    ...oldDecisionApiLoosens(before?.decisionApi, after.decisionApi),
  );
  if (
    now.accounts.some(
      account => !was.accounts.some(known => known.agent === account.agent && known.model === account.model),
    )
  )
    out.push('a login is added to the warden’s failover list');
  return out;
}

const goesDown = (before: number, after: number, what: string): readonly string[] =>
  after < before ? [`${what} goes down from ${String(before)} to ${String(after)}`] : [];

/**
 * A lower Jev price makes the dollar cap count less than is really spent; a shorter sweep or spawn gap makes the
 * warden spend more often. Each is held for the owner, in the words the owner confirmed them in before 5.0.
 */
function spendPaceLoosens(was: WardenConfig, now: WardenConfig): readonly string[] {
  return [
    ...goesDown(
      was.guard.usdPerMillionInputTokens,
      now.guard.usdPerMillionInputTokens,
      'the Jev price the cap counts with',
    ),
    ...goesDown(was.intervalMinutes, now.intervalMinutes, 'the minutes between Warden sweeps'),
    ...goesDown(was.minSpawnGapMinutes, now.minSpawnGapMinutes, 'the minutes between two Warden investigations'),
  ];
}

/** Moving a ferret acts only while the warden is on AND moving is. */
const movesOn = (config: WardenConfig): boolean => config.enabled && config.autoMove.enabled;

const AUTO_MOVE_TRIGGER_WORDS: Readonly<Record<(typeof WARDEN_AUTO_MOVE_TRIGGERS)[number], string>> = {
  rate_limited: 'whose login hit a usage limit',
  budget_exceeded: 'whose login passed its hard spend budget',
  login_ended: 'whose login ended',
};
function autoMoveLoosens(was: WardenConfig, now: WardenConfig): readonly string[] {
  const before = was.autoMove;
  const after = now.autoMove;
  return [
    ...(!(movesOn(was) && before.forceStopBackground) && movesOn(now) && after.forceStopBackground
      ? ["the Warden may now stop a ferret's own background jobs to move it"]
      : []),
    // A trigger nothing acts on yet widens nothing: a file that still names it is never held for the owner.
    ...after.when
      .filter(trigger => !before.when.includes(trigger) && !NOT_ACTIVE_TRIGGERS.includes(trigger))
      .map(trigger => `the Warden now also moves a ferret ${AUTO_MOVE_TRIGGER_WORDS[trigger]}`),
    ...after.targets
      .filter(target => !before.targets.includes(target))
      .map(target => `the Warden may now move ferrets onto ${target}`),
    ...(before.targets.length > 0 && after.targets.length === 0
      ? ['the Warden may now move ferrets onto any ready login of the same harness and provider']
      : []),
    ...goesDown(
      before.minHeadroomPercent,
      after.minHeadroomPercent,
      'the share a login must have left to be moved onto',
    ),
  ];
}
