/**
 * Merge consent's wiring: how the consent rules, the topic grant's facts, the agenda's deadline and the old grant records meet
 * the kernel and the other plugins. It lives here and not in `daemon/index.ts`, which a feature does not grow: index.ts calls
 * `mergeWiring` once and spreads what it returns.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { TopicsLive } from '@ferretry/core-asks/contract/v2';
import type { Clock, StatePort } from '@ferretry/kernel/contract';
import type { HookInvoker } from '@ferretry/kernel/manifest';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { LoopsApi } from '@ferretry/plugin-loops/contract';
import type { ProjectsApi, ProjectId } from '@ferretry/plugin-projects/contract';
import { milliseconds } from '@ferretry/std';
import type { GitAccountId, GitApiAnswer, GitApiCall } from '../../../contract/index.ts';
import { mergeGrantFacts } from '../../lib/merge-grant/facts.ts';
import { reviewProof } from '../../lib/merge-grant/review-proof.ts';
import { topicGrant } from '../../lib/merge-grant/topic-grant.ts';
import { MergeClaims } from './claims.ts';
import { mergeGrantRoutes } from './grant-routes.ts';
import { EndedGrants, type Lineage } from './grants.ts';
import { MergeConsent } from './resolver.ts';

/** How long one merge command waits for the owner's yes before it answers "still waiting" (the ferret runs it again). */
export const MERGE_WAIT_MS = 20_000;

export interface MergeWiringPorts {
  readonly state: StatePort;
  readonly clock: Pick<Clock, 'now' | 'nowMs' | 'after'>;
  /** Whether the daemon is shutting down: nothing more is scheduled then. */
  readonly stopping: () => boolean;
  /** The other plugins, when bound: `undefined` while one is off or not built yet. */
  readonly ferrets: () => Pick<FerretsApi, 'get' | 'resolve'> | undefined;
  readonly projects: () => Pick<ProjectsApi, 'mergeConsent'> | undefined;
  readonly asks: () => AsksApiV2 | undefined;
  readonly board: () => Pick<BoardApi, 'card' | 'mergeGate'> | undefined;
  readonly loops: () => Pick<LoopsApi, 'judgePassed'> | undefined;
  readonly api: (account: GitAccountId, call: GitApiCall) => Promise<GitApiAnswer>;
  /** The hooks, read at each refusal: while the Topics plugin is off no refusal speaks of a topic or its grant. Absent: on. */
  readonly hooks?: Pick<HookInvoker, 'provider'>;
}

export function mergeWiring(ports: MergeWiringPorts) {
  const topicsLive = (): boolean => ports.hooks?.provider(TopicsLive, 'topics') !== 'unavailable';
  const lineage = async (ferret: string): Promise<Lineage> => {
    const found = await ports.ferrets()?.get(ferret as never);
    if (found === undefined) return { kind: 'unknown' };
    if (found.parent === undefined) return { kind: 'lead' };
    const lead = await ports.ferrets()?.get(found.parent as never);
    return { kind: 'helper', lead: lead?.name ?? found.parent };
  };
  const facts = mergeGrantFacts(ports);
  const claims = new MergeClaims(ports.state);
  const consent = new MergeConsent({
    state: ports.state,
    lineage,
    nameOf: async ferret => (await ports.ferrets()?.get(ferret as never))?.name,
    reviewProof: async request => await reviewProof(facts, request),
    topicGrant: async request => await topicGrant(facts, request),
    topicsLive,
    claim: async (identity, ask) => await claims.claim(identity, ask),
    claimed: async (identity, ask) => await claims.claimed(identity, ask),
    setting: async project => (await ports.projects()?.mergeConsent(project as ProjectId)) ?? 'ask',
    api: ports.api,
    asks: ports.asks,
    nowMs: () => ports.clock.nowMs(),
    waitMs: MERGE_WAIT_MS,
    sleep: ms => new Promise<void>(done => ports.clock.after(milliseconds(ms), done)),
    after: (ms, fn) => void ports.clock.after(milliseconds(ms), fn),
  });
  // The agenda is bound after this build: join it as soon as it is there, so a merge question closes at its deadline and a
  // late yes is refused even when nobody has run a merge since this daemon started.
  const attach = (left: number): void => {
    const later = (): void => {
      if (left > 0 && !ports.stopping()) ports.clock.after(milliseconds(1_000), () => attach(left - 1));
    };
    // Not there yet (or still building): look again in a second.
    void Promise.resolve()
      .then(() => consent.attach())
      .then(joined => (joined ? undefined : later()))
      .catch(later);
  };
  attach(120);
  return {
    consent,
    routes: mergeGrantRoutes({
      grants: new EndedGrants(ports.state),
      resolve: async reference => (await ports.ferrets()?.resolve(reference)) ?? { kind: 'unknown' },
      topicsLive,
    }),
  };
}
