/**
 * Merge consent's wiring: how the consent rules, the topic grant's facts, the agenda's deadline and the old grant records meet
 * the kernel and the other plugins. It lives here and not in `daemon/index.ts`, which a feature does not grow: index.ts calls
 * `mergeWiring` once and spreads what it returns.
 */
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { type AuditDraft, auditKind, type GateApi } from '@ferretry/core-gate/contract';
import type { Clock, KernelPorts, StatePort } from '@ferretry/kernel/contract';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { LoopsApi } from '@ferretry/plugin-loops/contract';
import type { ProjectsApi, ProjectId } from '@ferretry/plugin-projects/contract';
import { milliseconds } from '@ferretry/std';
import {
  type GhRules,
  GIT_ACCOUNT_AUDIT,
  GitAccountsConfigFile,
  type GitAccountId,
  type GitApiAnswer,
  type GitApiCall,
} from '../../../contract/index.ts';
import type { AccessDevicesApi } from '../../../contract/others.ts';
import { ghRulesFrom } from '../../lib/gh-rules.ts';
import { mergeGrantFacts } from '../../lib/merge-grant/facts.ts';
import { reviewProof } from '../../lib/merge-grant/review-proof.ts';
import { topicAsks, topicGrant } from '../../lib/merge-grant/topic-grant.ts';
import { MergeClaims } from './claims.ts';
import { mergeGrantRoutes } from './grant-routes.ts';
import { EndedGrants, type Lineage } from './grants.ts';
import { AskBook } from '../gh-ask/book.ts';
import { GH_QUESTION, GhAsk } from '../gh-ask/ask.ts';
import { midnightAfter } from '../gh-ask/leave.ts';
import { ghLeaveRoutes } from '../gh-ask/leave-routes.ts';
import type { AskPasses } from '../gh-ask/passes.ts';
import { OwnerQuestions } from '../owner-question/owner-question.ts';
import { MERGE_QUESTION, MergeConsent, type MergeConsentDeps } from './resolver.ts';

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
  /** The devices paired now; none when Access is off: then no yes lasts. */
  readonly devices: () => Promise<readonly { readonly id: string }[] | undefined>;
  /** What ferrets may do on GitHub now, and a listener for when that moves. */
  readonly rules: () => GhRules;
  readonly rulesMoved: (listener: () => void) => void;
  readonly audit: (draft: AuditDraft) => Promise<void>;
  /** The passes the account service knows: a yes at Ask me is one of them. */
  readonly passes: AskPasses;
  /** Whether a push overwrites what the branch holds; absent: every push to the default branch counts as overwriting. */
  readonly overwrites?: MergeConsentDeps['overwrites'];
  /** The plugin list, read at each refusal: while the Topics plugin is off no refusal speaks of a topic or its grant. Absent: on. */
  readonly plugins?: { inventory(): readonly { readonly id: string; readonly on: boolean }[] };
}

/** What the wiring takes from the daemon itself. */
export const machinePorts = (
  kernel: Pick<KernelPorts, 'state' | 'clock' | 'lifecycle' | 'plugins' | 'config'>,
  gate: Pick<GateApi, 'audit'>,
  access: { current(): AccessDevicesApi | undefined },
) => ({
  state: kernel.state,
  clock: kernel.clock,
  stopping: () => kernel.lifecycle.stopping(),
  plugins: kernel.plugins,
  devices: async () => await access.current()?.devices(),
  rules: () => ghRulesFrom(kernel.config),
  rulesMoved: (listener: () => void) => {
    kernel.config.watch(GitAccountsConfigFile, listener);
    // A file that broke moves the rows too, and is no change of the version in effect.
    kernel.config.watchState(GitAccountsConfigFile, listener);
  },
  audit: async (draft: AuditDraft) => await gate.audit(draft),
});

export function mergeWiring(ports: MergeWiringPorts) {
  const topicsLive = (): boolean =>
    ports.plugins === undefined || ports.plugins.inventory().some(plugin => plugin.id === 'topics' && plugin.on);
  const lineage = async (ferret: string): Promise<Lineage> => {
    const found = await ports.ferrets()?.get(ferret as never);
    if (found === undefined) return { kind: 'unknown' };
    if (found.parent === undefined) return { kind: 'lead' };
    const lead = await ports.ferrets()?.get(found.parent as never);
    return { kind: 'helper', lead: lead?.name ?? found.parent };
  };
  const facts = mergeGrantFacts(ports);
  const claims = new MergeClaims(ports.state);
  const nameOf = async (ferret: string) => (await ports.ferrets()?.get(ferret as never))?.name;
  const time = {
    nowMs: () => ports.clock.nowMs(),
    waitMs: MERGE_WAIT_MS,
    sleep: (ms: number) => new Promise<void>(done => ports.clock.after(milliseconds(ms), done)),
    after: (ms: number, fn: () => void) => void ports.clock.after(milliseconds(ms), fn),
  };
  // One asker for every question of this plugin: Asks takes one answer check from it.
  const questions = new OwnerQuestions({ asks: ports.asks, ...time, answered: row => asking.tell(row) }, [
    MERGE_QUESTION,
    GH_QUESTION,
  ]);
  const asking = new GhAsk({
    questions,
    book: new AskBook(ports.state, time.nowMs),
    passes: ports.passes,
    asks: ports.asks,
    api: ports.api,
    nameOf,
    paired: async by => (await ports.devices())?.some(({ id }) => `device:${id}` === by) === true,
    midnight: midnightAfter,
    log: async (what, { ask, ferret, leave, choice }, actor) =>
      await ports.audit({
        event: auditKind(what === 'given' ? GIT_ACCOUNT_AUDIT.leaveGiven : GIT_ACCOUNT_AUDIT.leaveTakenBack),
        actor,
        subject: leave.account,
        outcome: 'succeeded',
        detail: { ferret: ferret.slice(0, 160), row: leave.row, repo: leave.repo, consentRef: ask, choice },
      }),
    nowMs: time.nowMs,
    waitMs: time.waitMs,
  });
  const consent = new MergeConsent({
    state: ports.state,
    lineage,
    nameOf,
    questions,
    reviewProof: async request => await reviewProof(facts, request),
    topicGrant: async request => await topicGrant(facts, request),
    topicAsks: async request => await topicAsks(facts, request),
    ...(ports.overwrites === undefined ? {} : { overwrites: ports.overwrites }),
    topicsLive,
    claim: async (identity, ask) => await claims.claim(identity, ask),
    claimed: async (identity, ask) => await claims.claimed(identity, ask),
    setting: async project => (await ports.projects()?.mergeConsent(project as ProjectId)) ?? 'ask',
    api: ports.api,
    asks: ports.asks,
    ...time,
  });
  const rowsMoved = (): void => void asking.rows(ports.rules()).catch(() => undefined);
  ports.rulesMoved(rowsMoved);
  // The agenda is bound after this build: join it as soon as it is there, so a merge question closes at its deadline and a
  // late yes is refused even when nobody has run a merge since this daemon started.
  const attach = (left: number): void => {
    const later = (): void => {
      if (left > 0 && !ports.stopping()) ports.clock.after(milliseconds(1_000), () => attach(left - 1));
    };
    // Not there yet (or still building): look again in a second.
    void Promise.resolve()
      .then(() => consent.attach())
      .then(joined => {
        if (!joined) return later();
        // A row that left Ask me while the daemon was off.
        rowsMoved();
      })
      .catch(later);
  };
  attach(120);
  return {
    consent,
    asking,
    routes: {
      ...ghLeaveRoutes(asking),
      ...mergeGrantRoutes({
        grants: new EndedGrants(ports.state),
        resolve: async reference => (await ports.ferrets()?.resolve(reference)) ?? { kind: 'unknown' },
        topicsLive,
      }),
    },
  };
}
