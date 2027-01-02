import { milliseconds } from '@ferretry/std';
import { StatePassiveAssignments } from '../adapters/credentials/state-passive-assignments.ts';
import { CodexPassiveReading } from '../lib/credentials/passive-codex.ts';
import { isKind } from '../lib/shared/harness.ts';
import { type LoginsFeature, built } from './types.ts';

/** How often the Codex passive reading looks for a rollout that moved: an unchanged one costs a stat. */
const CODEX_PASSIVE_USAGE_INTERVAL_MS = 30_000;
/** The kernel job that runs it. */
export const CODEX_PASSIVE_USAGE_JOB = 'logins.codex-passive-usage';

/**
 * The Codex logins' usage stays fresh from the rollouts of the ferrets launched on them (§8.2.3): one pass on an
 * interval, over the transcripts Ferrets' harness proved to be those ferrets' own. Ferrets off reads as no ferrets.
 */
export default {
  id: 'codex-passive',
  register: f => {
    const { kernel, uses, late } = f;
    const { clock, jobs, state } = kernel;
    const catalog = built(late.catalog, 'logins catalog');
    const store = built(late.store, 'login stores');
    const codexPassive = new CodexPassiveReading({
      logins: async () =>
        (await catalog.entries()).entries.flatMap(entry =>
          isKind(entry.credential.harness, 'codex')
            ? [{ subject: { id: entry.id, resolution: entry.resolution }, usedBy: entry.usedBy }]
            : [],
        ),
      sessions: async () => {
        const ferrets = uses.ferrets.current();
        if (ferrets === undefined) return [];
        return (await ferrets.list()).flatMap(ferret =>
          isKind(ferret.harness, 'codex') && ferret.state !== 'stopped'
            ? [
                {
                  id: ferret.id,
                  ...(ferret.runtime === undefined ? {} : { runtime: ferret.runtime }),
                  ...(ferret.login === undefined ? {} : { login: ferret.login }),
                  // Only where its login's `since` is first taken from; Logins keeps that record itself.
                  stateAt: Date.parse(ferret.stateAt),
                  onLoginSince: async () => {
                    const spent = await ferrets.loginTimeline?.(ferret.id);
                    // A ferret that records no launch (one brought over) says only where it is now, not since when.
                    if (spent === undefined || spent.launches === 0) return undefined;
                    // A change is written with the launch that made it; with none, it has been on its first login since it was made.
                    const { login, at } = spent.changes.at(-1) ?? { login: spent.first, at: ferret.createdAt };
                    return login !== undefined && login === ferret.login ? Date.parse(at) : undefined;
                  },
                  // The ferret as it is now, asked again once its transcript was read (a move may have come between).
                  current: async () => {
                    const now = await ferrets.get(ferret.id);
                    return now === undefined || !isKind(now.harness, 'codex') || now.state === 'stopped'
                      ? undefined
                      : {
                          ...(now.runtime === undefined ? {} : { runtime: now.runtime }),
                          ...(now.login === undefined ? {} : { login: now.login }),
                        };
                  },
                  open: async () => await (await ferrets.reading?.(ferret.id))?.transcriptBytes?.(),
                },
              ]
            : [],
        );
      },
      assignments: new StatePassiveAssignments(state),
      now: () => clock.nowMs(),
      write: (subject, record) => store.recordPassiveUsage(subject, record),
    });
    jobs.add({
      id: CODEX_PASSIVE_USAGE_JOB,
      schedule: { every: milliseconds(CODEX_PASSIVE_USAGE_INTERVAL_MS) },
      lane: 'worker',
      run: async () => {
        await codexPassive.pass();
      },
    });
    return undefined;
  },
} satisfies LoginsFeature;
