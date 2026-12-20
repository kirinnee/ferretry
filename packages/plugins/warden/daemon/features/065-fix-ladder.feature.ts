import { readToolLoop } from '../adapters/loop-transcript.ts';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { livenessTargets } from '../fleet.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../lib/stuck-ladder.ts';
import { liveGate } from '../lib/stuck-gate.ts';
import { parseWardenRuntimeState } from '../lib/state.ts';
import { scalars } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** One gate, the existing teller and the existing conditional stop. */
export default {
  id: 'fix-ladder-budgets',
  register: ({
    kernel,
    ferrets,
    nowMs,
    remedies,
    fleetNow,
    ladderHeld,
    boundedHold,
    stopIf,
    currentConfig,
    conversation,
    late,
  }) => {
    const launchKey = async (id: string): Promise<string> =>
      `L${parseWardenRuntimeState(await late.stuckPorts.state.read()).launches?.[id] ?? 0}`;
    const gate: StuckLadderPorts['gate'] = async (id, act, episode) => {
      const config = await currentConfig();
      if (!config.enabled) return 'Warden was switched off';
      const allowed =
        act === 'restart'
          ? config.mayActAlone.restart
          : act === 'stop'
            ? config.mayActAlone.kill
            : config.mayActAlone.nudge;
      if (!allowed) return 'this act was switched off';
      if (kernel.loop?.machineHold?.().shedOptional === true) return 'the machine is overloaded';
      return await liveGate(
        {
          ferret: async ferret => {
            const found = await ferrets.get(ferret as FerretId);
            if (found === undefined) return undefined;
            return {
              state: found.state,
              mode: found.mode ?? 'interactive',
              waiting: found.waiting !== undefined,
              ...(found.working === undefined ? {} : { workingUntil: found.working.until }),
              finished: found.finishedAt !== undefined,
            };
          },
          prompt: async ferret => await ferrets.prompt?.(ferret as FerretId),
          ownerHold: ladderHeld,
          launch: launchKey,
          launchedSince: (ferret, ms) => late.liveness.launchedSince(ferret, ms),
          compacting: ferret => late.liveness.isCompacting(ferret),
          fresh: async ferret => {
            const fleet = await fleetNow();
            const target = livenessTargets(fleet).find(candidate => candidate.id === ferret);
            if (target === undefined) return 'it is not in the fleet';
            const sampledAt = nowMs();
            const sample = await late.takeSample(target);
            if (episode?.cause === 'loop' && act !== 'message') {
              if (late.liveness.inGrace(ferret)) return 'it is inside its start grace';
              if (sample.paneHash === undefined || sample.model === undefined)
                return 'its screen or transcript could not be read';
              if (sample.subprocessAlive === true) return 'a command is running under it';
              const context = parseWardenRuntimeState(await late.stuckPorts.state.read()).looping?.[ferret];
              if (context === undefined) return 'its loop checkpoint could not be read';
              const since = Date.parse(fleet.find(session => session.config.id === ferret)?.state.turnStateAt ?? '');
              if (
                target.turn !== context.turn ||
                fleet.find(session => session.config.id === ferret)?.state.turnStateAt !== context.turnStartedAt
              )
                return 'its turn changed';
              const reading = await readToolLoop(conversation, ferret, since, nowMs(), undefined, {
                call: context.call,
                error: context.error,
                sinceMs: Date.parse(context.at),
              });
              if (nowMs() < sampledAt || nowMs() - sampledAt >= 30000) return 'the fresh loop look was late';
              return reading.kind === 'loop' &&
                reading.latest?.call === context.call &&
                reading.latest.error === context.error
                ? undefined
                : 'the same loop could not be proved now';
            }
            return late.liveness.freshLife(target, sample);
          },
          nowMs,
        },
        id,
        act,
        episode,
      );
    };
    const stuckLadder = new WardenStuckLadder({
      remedies,
      gate,
      launch: launchKey,
      stop: async (id, reason, episode) => {
        const launch = await ferrets.handle(id as FerretId);
        if (launch === undefined) throw new Error('its current launch could not be read');
        const stopped = await stopIf(id, launch, reason, async () => {
          const refusal = await boundedHold(
            (async () => {
              const config = await currentConfig();
              if (!config.enabled || !config.mayActAlone.kill) return 'the stop was switched off';
              return await gate(id, 'stop', episode);
            })(),
          );
          return refusal === undefined;
        });
        if (stopped !== 'stopped') throw new Error('the conditional stop was refused');
      },
      ended: async id => {
        const found = await ferrets.get(id as FerretId);
        return found === undefined || found.state === 'stopped' ? 'ended' : 'live';
      },
      lead: async request => await late.leadTeller.tell(request),
      journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
      nowMs,
    });
    Object.assign(late, { stuckLadder });
    return {};
  },
} satisfies WardenFeature;
