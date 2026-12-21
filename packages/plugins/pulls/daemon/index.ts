import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import { resolvedHome } from '@ferretry/plugin-projects/contract';
import { PullsChanged, PullsConfigDef } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { GithubClient } from './adapters/github/client.ts';
import { configDoorOf } from './features/watch/config-door.ts';
import { watchFeature } from './features/watch/index.ts';
import { branchPullsPort } from './features/branches/index.ts';
import { readMergeOrder } from './features/merge/order.ts';
import { checksPort } from './features/ci/port.ts';
import { ciRunsPort } from './features/ci/runs-port.ts';
import { prFlowLaunchParts } from './features/ferret/index.ts';
import { PullsCache } from './lib/cache/store.ts';
import { WatchStore } from './features/watch/store.ts';
import { JobLogCache } from './features/ci/index.ts';
import { pullsRoutes } from './routes.ts';
import { WebhookReceiver } from './features/webhook/receiver.ts';
import { webhookRoutes } from './features/webhook/routes.ts';
import { WebhookService } from './features/webhook/service.ts';
import { WEBHOOK_SECRETS } from '../contract/index.ts';

const RECONCILE_EVERY = milliseconds(10 * 60_000);

/**
 * PRs & CI (daemon half). E1 builds the GitHub client and the per-project cache and files no route. Each later unit adds
 * ONE registration line here (its routes, its watch job), importing the client built below.
 */
export default implementDaemon(manifest, {
  build: ({ needs, uses, kernel }) => {
    const cache = new PullsCache(kernel.state, () => kernel.clock.nowMs(), kernel.log);
    // Later units read GitHub through this one client (one budget, one cache).
    const jobLogs = new JobLogCache();
    const github = new GithubClient(needs.gitAccounts, cache, () => kernel.clock.nowMs(), kernel.log);

    // A removed project and a removed account take their cached private code with them, at once, on their events. The
    // sweep is the backstop for a removal this process missed (it was down), at boot and on a timer.
    const reconcile = async (): Promise<void> => {
      const [projects, accounts] = await Promise.all([needs.projects.list(), needs.gitAccounts.list()]);
      await cache.reconcile(new Set(projects.map(project => project.id)), new Set(accounts.map(account => account.id)));
    };
    kernel.jobs.add({
      id: 'cache-reconcile',
      schedule: { every: RECONCILE_EVERY },
      lane: 'worker',
      run: reconcile,
    });

    // E2: the watch of each project's PRs and CI. Its pushes go through Access when Access is there.
    const watch = watchFeature({
      github,
      store: new WatchStore(kernel.state, kernel.log),
      projects: async () => await needs.projects.list(),
      accounts: async () => await needs.gitAccounts.list(),
      config: () => kernel.config.file(PullsConfigDef),
      buzz: () => {
        const access = uses.access.current();
        return access === undefined ? undefined : async buzz => await access.buzz(buzz);
      },
      changed: (project, detail) =>
        kernel.events.publish(PullsChanged, detail === undefined ? { project } : { project, ...detail }),
      nowMs: () => kernel.clock.nowMs(),
      random: () => Math.random(),
      log: kernel.log,
      jobs: kernel.jobs,
      ferretProjects: async ferret => {
        // Absent while Ferrets is not bound (or throws while the kernel is still building): then no ferret is placed.
        const folder = await (async () => {
          try {
            return (await uses.ferrets.current()?.get(ferret as FerretId))?.folder;
          } catch {
            return undefined;
          }
        })();
        if (folder === undefined) return [];
        return (await needs.projects.list())
          .filter(project => folder === project.path || folder.startsWith(`${project.path.replace(/\/+$/u, '')}/`))
          .map(project => project.id);
      },
      door: configDoorOf(kernel.config),
    });

    // P16: instant updates. A delivery is only a poke; the sealed per-hook secret never leaves this feature.
    const opened = () => uses.sealed.current()?.open(kernel.state, WEBHOOK_SECRETS);
    const webhooks = new WebhookService({
      state: kernel.state,
      // Without the Vault there is nowhere to seal a secret, so no hook is made and every delivery is refused.
      sealed: {
        names: async () => (await opened()?.names()) ?? [],
        put: async (name, value) => {
          const handle = opened();
          if (handle === undefined) throw new Error('no sealed store');
          await handle.put(name, value);
        },
        get: async name => await opened()?.get(name),
        getBytes: async name => await opened()?.getBytes(name),
        delete: async name => (await opened()?.delete(name)) ?? false,
      },
      github,
      projects: async () => await needs.projects.list(),
      accounts: async () => await needs.gitAccounts.list(),
      tunnelOrigin: () => {
        const carrier = uses.connections
          .current()
          ?.carriers()
          .find(published => published.kind === 'tunnel');
        return carrier?.kind === 'tunnel' ? new URL(carrier.url).origin : undefined;
      },
      randomHex: bytes => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('hex'),
      log: kernel.log,
    });
    const receiver = new WebhookReceiver({
      hookOf: async id => await webhooks.hookOf(id),
      secretOf: async id => await webhooks.secretOf(id),
      poke: request => void watch.service.poke(request),
      nowMs: () => kernel.clock.nowMs(),
    });
    kernel.jobs.add({
      id: 'webhook-reconcile',
      schedule: { every: milliseconds(2 * 60_000) },
      lane: 'worker',
      run: async () => await webhooks.drain(),
    });

    return {
      // G3 U5: Tidy asks which PR each worktree branch had. P10: the push helper, the `gh` shim and the in-app actions
      // call `poke` the moment they act, so a look at that repository is brought forward.
      provides: {
        pulls: {
          ...branchPullsPort({ github, projects: needs.projects, nowMs: () => kernel.clock.nowMs() }),
          // E8: the round judge's required checks and per-check results, read by commit.
          ...checksPort({ github, projects: needs.projects }),
          // PJ-7: the timing of every check on a head, for Warden's CI-wait watch.
          ...ciRunsPort({ github, projects: needs.projects, nowMs: () => kernel.clock.nowMs() }),
          poke: async request => await watch.service.poke(request),
          // The project's repo order: a ferret's `gh pr merge` asks it before any merge goes out (rejects when Board cannot be read).
          mergeOrder: async (repo, number) =>
            (await readMergeOrder(uses.board.current(), repo, number, { refuseUnreadable: true }))?.words,
        },
      },
      routes: {
        ...webhookRoutes(webhooks, receiver),
        ...pullsRoutes(
          {
            github,
            cache,
            logs: jobLogs,
            projects: needs.projects,
            accounts: needs.gitAccounts,
            ferret: {
              ferrets: () => uses.ferrets.current(),
              projects: needs.projects,
              home: () => resolvedHome(kernel.paths),
            },
            nowMs: () => kernel.clock.nowMs(),
            ferrets: () => uses.ferrets.current(),
            board: () => uses.board.current(),
            // E7: a post is recorded through Gate, or it is not made.
            post: {
              record: () => {
                const gate = uses.gate.current();
                return gate === undefined ? undefined : async draft => await gate.audit(draft);
              },
              log: kernel.log,
              // A comment just posted from the app: look at the repository now (it never throws and never waits).
              poke: request => void watch.service.poke(request),
            },
          },
          watch,
        ),
      },
      hooks: {
        // P16: a disconnect asks while the token still exists, so this account's hooks are deleted on GitHub then.
        'git-accounts.retirers': () => [
          { id: 'pulls-webhooks', item: { retire: async id => await webhooks.retireAccount(id) } },
        ],
        // P12: ONE instruction, the push → PR → CI loop, for a ferret in a project with a linked GitHub account.
        'launch.parts': () => [
          {
            id: 'pulls-pr-flow',
            item: prFlowLaunchParts({
              projects: needs.projects,
              accounts: needs.gitAccounts,
              home: () => resolvedHome(kernel.paths),
            }),
          },
        ],
      },
      subscribers: {
        'projects.removed': async payload => {
          const id = (payload as { id: string }).id;
          jobLogs.clear();
          await cache.purgeProject(id);
          await watch.service.forgetProject(id);
          await webhooks.retireWhere(hook => hook.project === id);
        },
        // A scan or a move that drops a repository: the hook it held comes down with it, not with the project.
        'projects.changed': async () => {
          await webhooks.retireUnlisted();
        },
        // A reconnect of the same GitHub user reuses the id, so the old cache must be gone before it can be read again.
        'git-accounts.removed': async payload => {
          const id = (payload as { id: GitAccountId }).id;
          jobLogs.clear();
          await cache.purgeAccount(id);
          await watch.service.forgetAccount(id);
          await webhooks.retireWhere(hook => hook.account === id);
        },
      },
    };
  },
});
