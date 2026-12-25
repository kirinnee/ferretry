import type { WardenConfig } from './protocol.ts';
import { rankMoveTargets } from './auto-move.ts';
import type { WardenMoveCandidates } from './prompt.ts';
import type { WardenSessionView } from './types.ts';
import { allowedMove } from './auto-move-allowed.ts';
import type { WardenAutoMovePorts } from './auto-move-ports.ts';

/**
 * For each ferret, the logins it could be moved to: the ready ones, most headroom first. With `onlyMarked` (the investigation's
 * list, whose `fy ferret move -a <login>` really moves) only those the owner allowed (owner decision 17 Dec: "only between logins I
 * mark as allowed"): BOTH the login the ferret is on and the one it would go to carry the mark. Without it (the login a person
 * is told to switch to by hand) every ready login is named: the mark limits what the Warden does by itself, not what a person may do.
 * A ferret whose login cannot be read, or any ferret when the facts cannot be, gets an empty list — which the prompt reads as
 * "do not move".
 */
export async function moveCandidates(
  ports: WardenAutoMovePorts,
  sessions: readonly Pick<WardenSessionView, 'config'>[],
  config: WardenConfig,
  options: { readonly onlyMarked?: boolean } = {},
): Promise<readonly WardenMoveCandidates[]> {
  const facts = await ports.facts().catch(() => undefined);
  const live = await Promise.all(
    sessions.map(async view => {
      const launch = await ports.launchOf(view.config.id).catch(() => undefined);
      return { ...view, config: { ...view.config, model: launch?.model, effort: launch?.effort } };
    }),
  );
  return live.flatMap(({ config: session }) => {
    if (session.agent === undefined || session.harness === undefined) return [];
    const ready =
      facts === undefined
        ? []
        : rankMoveTargets({
            source: {
              agent: session.agent,
              harness: session.harness,
              ...(session.model === undefined ? {} : { model: session.model }),
              ...(session.effort === undefined ? {} : { effort: session.effort }),
            },
            facts,
            targets: config.autoMove.targets,
            minHeadroomPercent: config.autoMove.minHeadroomPercent,
          }).ready.filter(
            target => options.onlyMarked !== true || allowedMove(facts, session.agent ?? '', target) !== undefined,
          );
    return [{ sessionId: session.id, currentAgent: session.agent, candidates: ready.map(r => r.wrapper) }];
  });
}
