import { AGENT_ORIGIN, type FerretId } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import { StateMachineMembers } from '../adapters/index.ts';
import { McpCatchUp } from '../lib/mcp-catch-up.ts';
import type { WardenContext, WardenBindings } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often a waiting ferret is looked at for its quiet moment. */
const MCP_CATCH_UP_TICK_SECONDS = 10;

/** Where what is waiting is kept, inside the Warden's state file. */
const MCP_CATCH_UP_REF = 'warden:mcp-catch-up';

function register({
  host,
  kernel,
  ferrets,
  nowMs,
  nowIso,
  ladderHeld,
  boundedHold,
  currentConfig,
  late,
}: Pick<
  WardenContext,
  'host' | 'kernel' | 'ferrets' | 'nowMs' | 'nowIso' | 'ladderHeld' | 'boundedHold' | 'currentConfig'
> & { readonly late: Pick<WardenBindings, 'service' | 'loop'> }) {
  const catchUp = new McpCatchUp({
    ferret: async id => {
      const found = await ferrets.get(id as FerretId);
      if (found !== undefined) return found;
      return (await ferrets.rosterComplete?.()) === true ? 'gone' : undefined;
    },
    launch: async id => await ferrets.launchFacts(id as FerretId),
    // The same hold reads the done check and the stop check make; unread is held.
    held: async id => await boundedHold(ladderHeld(id)),
    holdActs: async () => {
      const config = await currentConfig();
      if (!config.mcpCatchUp) return 'automatic MCP catch-up restarts are off';
      if (!config.enabled || !config.mayActAlone.restart) return 'the Warden may not restart a ferret';
      if (kernel.loop?.machineHold?.().holdStarts === true) return 'the machine holds new starts';
      return undefined;
    },
    restart:
      ferrets.move === undefined
        ? undefined
        : async (id, runtime, keep, stillAllowed) => {
            // Onto the runtime it is already on: Ferrets' Restart CLI, which refuses work it cannot show will survive.
            const moved = await ferrets.move!(id as FerretId, runtime, {
              origin: AGENT_ORIGIN,
              actor: 'warden',
              movedBy: 'warden',
              expectedAgent: runtime,
              conversation: 'resume',
              keep,
              require: {
                exactSettings: true,
                stillAllowed,
                holdRevision: () => host.terminals?.()?.paneHoldRevision?.(id as FerretId),
                claimForStop: () => host.terminals?.()?.claimForStop?.(id as FerretId),
              },
            });
            return moved.ok ? { ok: true } : { ok: false, code: moved.error.code };
          },
    // The sweep's own chain: no sweep act (a nudge, a restart, a move) runs on the ferret meanwhile.
    lane: async work => await late.loop.exclusive(work),
    restarted: async (id, servers) => {
      await late.loop.exclusive(
        async () =>
          await late.service.noteAct({
            at: nowIso(),
            sessionId: id,
            action: 'restart',
            outcome: 'done',
            by: 'warden',
            detail: `restarted at a quiet moment so it can call ${servers.join(', ')}`,
          }),
      );
    },
    store: new StateMachineMembers(kernel.state, MCP_CATCH_UP_REF),
    now: nowMs,
    log: (event, data) => kernel.log.info(event, data),
  });
  const failed = (): void => kernel.log.warn('warden.mcp_catch_up_failed', {});
  host.behindListeners?.push(async event => await catchUp.behind(event).catch(failed));
  host.launchListeners?.push(ferret => void catchUp.launched(ferret).catch(failed));

  return {
    bindings: { mcpOutdated: () => catchUp.outdated() },
    arm: (stopped: () => boolean) => {
      const stopTick = kernel.clock.every(milliseconds(MCP_CATCH_UP_TICK_SECONDS * 1000), () => {
        if (!stopped()) void catchUp.look().catch(failed);
      });
      return { stopTick };
    },
  };
}

export default {
  id: 'mcp-catch-up',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
