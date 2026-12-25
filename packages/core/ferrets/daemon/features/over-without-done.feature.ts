import { ApiError, jsonResponse } from '@ferretry/kernel/contract';
import {
  FERRET_WAKE_KEY,
  type FerretId,
  FerretWake,
  type RunnerHandle,
  QUESTION_OPEN_KEY,
  QuestionOpen,
  OverAskedFiles,
  WAITED_ROUTE,
  WaitedRequestSchema,
  type FerretsApi,
} from '../../contract/index.ts';
import { KeyedSerialExecutor } from '../adapters/storage/keyed-serial-executor.ts';
import { harnessFrom } from '../lib/harnesses.ts';
import { liveHelpers } from '../lib/over/helpers.ts';
import { endBounded, fitted, newestAgentText } from '../lib/over/last-words.ts';
import { readScreen } from '../lib/over/screen.ts';
import { OverService } from '../lib/over/service.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** The binary's name as the instructions every ferret reads spell it (the same constant the other Ferrets features carry). */
const BINARY = 'fy';

/** How many of the newest transcript entries are looked through for the agent's last words (a turn ends on a few tool calls at most). */
const LAST_WORDS_LOOK = 60;

/**
 * A HELPER'S TURN IS OVER AND IT NEVER SAID DONE (`contract/over-without-done.ts`): the route a wait polls, the two Ferrets
 * port members, and the reads and acts the judge (`lib/over/`) is handed. Nothing here decides: `lib/over/judge.ts` does.
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, hooks, registry, service, runnerOf } = f;
  const serial = new KeyedSerialExecutor();
  const asId = (ferret: string): FerretId => ferret as FerretId;
  const over = new OverService({
    nowMs: () => kernel.clock.nowMs(),
    binary: BINARY,
    serial: async (ferret, work) => await serial.run(ferret, work),
    mayTouch: (caller, target) => registry.mayTouch(asId(caller), asId(target)),
    record: ferret => {
      const held = registry.get(asId(ferret));
      return held === undefined
        ? undefined
        : {
            parent: held.parent,
            mode: held.mode,
            machine: held.machine,
            state: held.state,
            stateAt: held.stateAt,
            launchCount: held.launchCount,
            harness: held.harness,
          };
    },
    declared: ferret => {
      const working = registry.workingOf(asId(ferret));
      return (
        registry.waitingOf(asId(ferret)) !== undefined ||
        (working !== undefined && Date.parse(working.until) > kernel.clock.nowMs())
      );
    },
    screen: async ferret =>
      await readScreen({
        pane: async () => {
          const seen = await (await service.harness(asId(ferret)))?.observe?.();
          return seen?.ok === true ? seen.value : undefined;
        },
        prompt: async () => await service.prompt(asId(ferret)),
        questionOpen: async () => {
          const found = hooks.provider(QuestionOpen, QUESTION_OPEN_KEY);
          return found === 'unavailable' ? false : await found.isOpen(asId(ferret));
        },
      }),
    pending: async ferret => {
      const found = hooks.provider(FerretWake, FERRET_WAKE_KEY);
      if (found === 'unavailable') return { pending: 'unknown' as const };
      return await found.pendingFor(asId(ferret)).catch(() => ({ pending: 'unknown' as const }));
    },
    helpers: ferret =>
      liveHelpers(
        {
          children: id => registry.children(asId(id)),
          stateOf: id => {
            const held = registry.get(asId(id));
            if (held === undefined) return f.isArchived(id) ? 'ended' : 'unknown';
            return held.state === 'stopped' ? 'ended' : 'live';
          },
        },
        ferret,
      ),
    readAsked: async ferret => {
      try {
        const read = await kernel.state.read(OverAskedFiles, ferret);
        if (read.ok) return read.value === undefined ? { state: 'none' } : { state: 'record', record: read.value };
        // The read itself failed: unreadable. Read, and no JSON or not the schema: damaged.
        return read.error.reason === 'io' || read.error.reason === 'missing'
          ? { state: 'unreadable' }
          : { state: 'damaged' };
      } catch {
        return { state: 'unreadable' };
      }
    },
    warn: message => kernel.log.warn('over-asked', { message }),
    writeAsked: async (ferret, asked) => {
      try {
        await kernel.state.write(OverAskedFiles, asked, ferret);
        return true;
      } catch {
        return false;
      }
    },
    wake: async (ferret, key, text) => {
      const found = hooks.provider(FerretWake, FERRET_WAKE_KEY);
      if (found === 'unavailable') return { state: 'unavailable' };
      try {
        const receipt = await found.wake(asId(ferret), { key, text });
        if (receipt.kind !== 'accepted') return { state: 'refused' };
        return receipt.state === 'delivered'
          ? { state: 'delivered', ...(receipt.at === undefined ? {} : { at: receipt.at }) }
          : { state: 'not-yet' };
      } catch {
        return { state: 'unavailable' };
      }
    },
    background: async (ferret, report) => {
      try {
        const key = registry.get(asId(ferret))?.harness;
        const harness = key === undefined ? undefined : harnessFrom(hooks, key);
        if (harness?.backgroundWork === undefined) return 'unknown';
        return await harness.backgroundWork(asId(ferret), {
          report,
          screen: async () => {
            const handle = registry.get(asId(ferret))?.handle as RunnerHandle | undefined;
            const pane =
              handle === undefined ? undefined : await runnerOf(asId(ferret))?.replyPane?.(handle, asId(ferret));
            return pane?.screen;
          },
        });
      } catch {
        return 'unknown';
      }
    },
    // The newest text the AGENT said, from its transcript through its harness: never the screen, whose last lines are an input
    // box, status lines and a grey suggestion. Masked whole as every other read of it, then bounded from the end.
    lastWords: async ferret => {
      try {
        const seam = await service.harness(asId(ferret));
        const said = newestAgentText((await seam?.transcript.read())?.slice(-LAST_WORDS_LOOK) ?? []);
        if (said === undefined) return undefined;
        const masked = await kernel.redaction.read(async scope =>
          scope.textAsync === undefined ? scope.text(said) : await scope.textAsync(said),
        );
        return endBounded(masked);
      } catch {
        return undefined;
      }
    },
  });
  // The hook feature feeds it: a turn's end (the Stop report) and a sign that a turn began (a conversation report).
  f.late.over = over;
  const port: Partial<FerretsApi> = {
    waited: async (ferret, forSeconds, caller) => await over.waited(ferret, forSeconds, caller),
    // Only the Warden holds this member (`overPortFor`), and only for itself: the judge claims for itself inside.
    claimTurnQuestion: async (ferret, by) => (by === 'warden' ? await over.claimTurnQuestion(ferret, by) : 'unknown'),
  };
  return {
    port,
    routes: {
      [WAITED_ROUTE]: async call => {
        const id = await f.pathFerret(call);
        f.agentMayReach(call, id);
        const asked = WaitedRequestSchema.safeParse(await f.body(call));
        if (!asked.success)
          throw new ApiError(400, 'forSeconds is a whole number of seconds, 5 to 120', 'invalid_request');
        const answer = await over.waited(id, asked.data.forSeconds);
        if (answer === undefined) throw new ApiError(404, `no ferret ${id}`, 'not-found');
        return jsonResponse(fitted(answer));
      },
    },
  };
}

export default { id: 'over-without-done', register } satisfies FerretsFeature;

/** Only the Warden claims a turn's question for itself; every other needer reads the word and waits. */
export function overPortFor(needer: string, port: Partial<FerretsApi>): Partial<FerretsApi> {
  const { claimTurnQuestion, ...reads } = port;
  void claimTurnQuestion;
  return needer === 'warden' ? port : reads;
}
