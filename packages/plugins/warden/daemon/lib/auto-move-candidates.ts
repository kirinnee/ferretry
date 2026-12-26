import type { WardenConfig } from './protocol.ts';
import { rankMoveTargets } from './auto-move.ts';
import type { WardenMoveCandidates } from './prompt.ts';
import type { WardenSessionView } from './types.ts';
import type { WardenAutoMovePorts } from './auto-move-ports.ts';

/**
 * For each ferret, the logins an investigation may pick for it (`fy ferret move -a <login>`): the ready ones, most
 * headroom first. A ferret whose login cannot be read, or any ferret when the facts cannot be, gets an empty list —
 * which the prompt reads as "do not move".
 */
export async function moveCandidates(
  ports: WardenAutoMovePorts,
  sessions: readonly Pick<WardenSessionView, 'config'>[],
  config: WardenConfig,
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
          }).ready;
    return [{ sessionId: session.id, currentAgent: session.agent, candidates: ready.map(r => r.wrapper) }];
  });
}
