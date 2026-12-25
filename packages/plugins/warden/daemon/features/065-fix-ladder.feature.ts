import { WARDEN_SWEEP_ORIGIN } from '../lib/remedy.ts';
import { runtimeRefusal } from '../lib/foreign-pack.ts';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { hasOpenQuestion, livenessTargets } from '../fleet.ts';
import { authorizeWardenResume } from '../resume-guard.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../lib/stuck-ladder.ts';
import { liveGate } from '../lib/stuck-gate.ts';
import { MACHINE_HELD } from '../lib/fix-ladder.ts';
import { daemonBusy } from '../lib/jev-memory.ts';
import { scalars, stopwatch } from './shared.ts';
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
    host,
    launches,
    launchKey,
    acted,
  }) => {
    const stoppedReading: StuckLadderPorts['stopped'] = async (id, episode) => {
      if (!launches.same(id, episode.launch)) return { state: 'moved' };
      const target = await ferrets.get(id as FerretId);
      if (target === undefined) return { state: 'unknown' };
      if (target.state !== 'stopped') return { state: 'live' };
      const causes = await ferrets.causes!(id as FerretId);
      if (causes.kind !== 'read') return { state: 'unknown' };
      const cause = causes.causes.at(-1);
      const before = episode.stopBefore;
      if (
        before === undefined ||
        (before.last === JSON.stringify(cause ?? null) && causes.causes.length <= before.count)
      )
        return { state: 'moved' };
      return cause?.act === 'stop' && cause.actor.kind === 'warden'
        ? { state: 'stopped', cause: JSON.stringify(cause) }
        : { state: 'unknown' };
    };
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
      // A nudge is one typed line into a pane that already exists (no process, no model call): the one act that is needed MOST
      // when the machine is busy, so it waits only when the DAEMON itself is late or out of memory. The others stay shed for load.
      if (act === 'nudge') {
        if (daemonBusy(machine, kernel.loop?.machineStrain?.())) return MACHINE_HELD.daemonBusy;
      } else if (machine?.shedOptional === true) return MACHINE_HELD.overloaded;
      if (act === 'restart' && (machine === undefined || machine.holdStarts)) return MACHINE_HELD.startsHeld;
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
      remedies: {
        ...remedies,
        interrupt: async (id, only) => {
          const pane = launches.pane(only.launch);
          if (pane === undefined || !launches.same(id, only.launch)) return { pressed: false };
          return await remedies.interrupt(id, {
            launch: pane,
            confirm: async () => launches.same(id, only.launch) && (await only.confirm()),
          });
        },
      },
      gate,
      outage: () => late.outage,
      launch: launchKey,
      present: async id => (await ferrets.get(id as FerretId)) !== undefined,
      stopBaseline: async id => {
        const read = await ferrets.causes!(id as FerretId);
        return read.kind === 'read'
          ? { count: read.causes.length, last: JSON.stringify(read.causes.at(-1) ?? null) }
          : undefined;
      },
      stop: async (id, reason, episode, act) => {
        const launch = launches.pane(episode.launch);
        if (launch === undefined || !launches.same(id, episode.launch)) return false;
        let confirmed = false;
        if ((await boundedHold(ladderHeld(id))) !== undefined) return false;
        const stopped = await stopIf(
          id,
          launch,
          reason,
          async () => {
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
            // A restart starts the ferret again: only a plain stop needs somebody to take it over.
          },
          act === 'restart' ? undefined : 'stuck',
        );
        if (stopped !== 'stopped' || !confirmed) return false;
        const reading = await stoppedReading(id, episode);
        if (reading.state === 'moved') return 'moved';
        if (reading.state !== 'stopped')
          throw new Error('the conditional stop result has no confirmed Warden cause for this launch');
        return true;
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
      stopped: stoppedReading,
      start: async (id, message) => await startStopped(id, message, WARDEN_SWEEP_ORIGIN),
      lead: async request => {
        // Where the stop of this stuck ferret has its open point, only the ladder speaks (the old notice says "no reply is needed").
        if (
          request.cause.kind === 'unanswered' &&
          request.cause.stopped &&
          (await late.stopLadder?.hasLivePoint(`warden:stuck:${request.sessionId}:`).catch(() => false)) === true
        )
          return 'already';
        return await late.leadTeller.tell(request);
      },
      journal: {
        record: (type, data) => {
          if (
            type === 'fleet.warden_ladder_action' &&
            typeof data.sessionId === 'string' &&
            (data.action === 'stop' || data.action === 'restart') &&
            (data.outcome === 'done' || data.outcome === 'held' || data.outcome === 'failed')
          )
            acted(data.sessionId, data.action, data.outcome);
          kernel.log.info(type, scalars(data));
        },
      },
      nowMs,
      monotonicMs: () => (host.monotonicMs ?? stopwatch.monotonicMs)(),
    });
    Object.assign(late, { stuckLadder });
    return {};
  },
} satisfies WardenFeature;
