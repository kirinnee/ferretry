import { WARDEN_SWEEP_ORIGIN } from '../lib/remedy.ts';
import { runtimeRefusal } from '../lib/foreign-pack.ts';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { hasOpenQuestion, livenessTargets } from '../fleet.ts';
import { authorizeWardenResume } from '../resume-guard.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../lib/stuck-ladder.ts';
import { liveGate } from '../lib/stuck-gate.ts';
import { scalars } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** One gate, the existing teller and the existing conditional stop. */
export default {
  id: 'fix-ladder-budgets',
  register: ({
    kernel,
    ferrets,
    asks,
    nowMs,
    remedies,
    fleetNow,
    ladderHeld,
    boundedHold,
    stopIf,
    startStopped,
    currentConfig,
    late,
  }) => {
    const launchKey = async (id: string): Promise<string | undefined> => await ferrets.handle(id as FerretId);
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
      const machine = kernel.loop?.machineHold?.();
      if (machine?.shedOptional === true) return 'the machine is overloaded';
      if (act === 'restart' && (machine === undefined || machine.holdStarts))
        return 'the machine holds starts or its reading is unavailable';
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
            const target = livenessTargets(await fleetNow()).find(candidate => candidate.id === ferret);
            if (target === undefined) return 'it is not in the fleet';
            return late.liveness.freshLife(target, await late.takeSample(target));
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
      present: async id => (await ferrets.get(id as FerretId)) !== undefined,
      stop: async (id, reason, episode, act) => {
        const launch = episode.launch;
        if (launch === undefined) throw new Error('its current launch could not be read');
        let confirmed = false;
        const stopped = await stopIf(id, launch, reason, async () => {
          const refusal = await boundedHold(
            (async () => {
              const config = await currentConfig();
              if (!config.enabled || !(act === 'restart' ? config.mayActAlone.restart : config.mayActAlone.kill))
                return 'the stop was switched off';
              return await gate(id, act, episode);
            })(),
          );
          confirmed = refusal === undefined;
          return confirmed;
        });
        return stopped === 'stopped' && confirmed;
      },
      startCheck: async id => {
        const config = await currentConfig();
        if (!config.enabled || !config.mayActAlone.restart) return 'automatic restart was switched off';
        const hold = kernel.loop?.machineHold?.();
        if (hold === undefined || hold.holdStarts) return 'the machine holds starts or its reading is unavailable';
        const target = await ferrets.get(id as FerretId);
        if (target === undefined || target.runtime === undefined) return 'the ferret or its runtime could not be read';
        authorizeWardenResume(target, await ferrets.list(), await hasOpenQuestion(asks, target.id));
        const folder = await ferrets.workFolder(id as FerretId);
        if (folder === undefined) return 'the work folder could not be read';
        const facts = await late.facts.facts();
        const runtime = facts.runtimes.find(row => row.name === target.runtime);
        if (runtime === undefined || !runtime.launch.available) return 'its runtime cannot start';
        const login = facts.credentials.find(row => row.id === runtime.credential.id);
        if (login === undefined || !['ready', 'refresh_due'].includes(login.status.word ?? ''))
          return 'its login is unusable or its readiness could not be read';
        const refusal = runtimeRefusal(runtime, target.model, facts);
        if (refusal !== undefined) return refusal.message;
        return await boundedHold(ladderHeld(id, target.state === 'stopped'));
      },
      stopped: async (id, since) => {
        const target = await ferrets.get(id as FerretId);
        if (target === undefined) return { state: 'unknown' };
        if (target.state !== 'stopped') return { state: 'live' };
        const causes = await ferrets.causes!(id as FerretId);
        if (causes.kind !== 'read') return { state: 'unknown' };
        const cause = causes.causes.at(-1);
        return cause?.act === 'stop' && cause.actor.kind === 'warden' && Date.parse(cause.at) >= Date.parse(since)
          ? { state: 'stopped', cause: JSON.stringify(cause) }
          : { state: 'unknown' };
      },
      start: async (id, message) => await startStopped(id, message, WARDEN_SWEEP_ORIGIN),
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
