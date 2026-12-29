import { FerretsPort, LaunchParts } from '@ferretry/core-ferrets/contract';
import { definePlugin, panel, renderer, screen, verb } from '@ferretry/kernel/manifest';
import { GitAccountDisconnected, GitAccountRetirers, GitAccountsPort } from '@ferretry/plugin-git-accounts/contract';
import { ProjectsPort, ProjectChanged, ProjectRemoved } from '@ferretry/plugin-projects/contract';
import { AccessPort } from './contract/others.ts';
import { SealedDocumentsPort } from '@ferretry/core-vault/contract';
import { ConnectionsPort } from '@ferretry/plugin-connections/contract';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import { GatePort } from '@ferretry/core-gate/contract';
import {
  FERRET_PR_SLOT,
  FERRET_PR_VERBS,
  PULLS_CACHE,
  PULLS_WORDS,
  PullsChanged,
  PullsPort,
  PullsConfigDef,
  WATCH_STATE,
  WEBHOOK_SECRETS,
  WEBHOOK_STATE,
} from './contract/index.ts';
import { PULLS_ROUTES } from './manifest/routes.ts';

/**
 * PRs & CI (r9 track E): a project's pull requests and CI, inside Ferretry. E1 is the base the other units stand on: the
 * contract, a GitHub client over `git-accounts`' api seam (ETag reads, `Link` paging, a rate budget) and the per-project
 * cache. E1 filed no route; each later unit adds its own route declaration here and one registration line to `daemon/routes.ts`. E8 files the CI reads; E4 files the PR page (route and screen).
 *
 * NO TOKEN. This plugin names an account by id and `git-accounts` places the token on the request; nothing here can
 * read one. It needs no network permission of its own for the same reason: it never makes the request.
 */
export default definePlugin({
  id: 'pulls',
  title: 'PRs & CI',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command', 'view'],
  words: PULLS_WORDS,

  needs: { gitAccounts: GitAccountsPort, projects: ProjectsPort },
  // E2 buzzes the phone through Access when it is there; without it the watch still keeps and shows PRs.
  // E7 records every post through Gate's audit door; with no Gate no post is made.
  // P5: Ferrets (where a quote can go) and Conversation (the app half sends it through the machine's outbox), both optional.
  // P10: a ferret's poke is limited to its own project, and Ferrets says which folder a ferret works in.
  uses: {
    access: AccessPort,
    gate: GatePort,
    ferrets: FerretsPort,
    conversation: ConversationPort,
    // P6: a card made from an issue goes on the project's board; without Board issues are still read.
    board: BoardPort,
    connections: ConnectionsPort,
    sealed: SealedDocumentsPort,
  },
  // G3 U5: the latest PR of each branch, for the worktree cleanup.
  provides: { pulls: PullsPort },

  actions: {
    routes: PULLS_ROUTES,
    cli: [
      verb('pr status', FERRET_PR_VERBS.status), // P12
      verb('pr logs', FERRET_PR_VERBS.logs),
      verb('project status', FERRET_PR_VERBS.project),
    ],
  },

  // P12: the one instruction that teaches push, PR and CI to a ferret in a linked project.
  hooks: { takes: [{ hook: LaunchParts }, { hook: GitAccountRetirers }] },

  ui: {
    screens: [
      // E3: the list of open PRs per project (and the watch switch). The nav entry sits after Projects (35).
      screen('pulls', { path: 'pulls', nav: { label: 'PRs & CI', icon: 'git-pull-request', order: 37 } }),
      // E4: the PR page.
      screen('pull', { path: 'pulls/:project/:repo/:number' }),
      // P12: the same PR page, opened on its CI tab (the strip's "+N more" lands here).
      screen('pull-ci', { path: 'pulls/:project/:repo/:number/ci' }),
      // P6: one issue of a project (read-only, with "Make a card").
      screen('issue', { path: 'pulls/:project/:repo/issues/:number' }),
      // E9 (CI run page): one workflow run's jobs, steps and timing. No nav entry: a run is reached from a PR's CI tab.
      screen('ci-run', { path: 'pulls/:project/:repo/runs/:runId' }),
    ],
    // P12: the PR & CI strip above the composer, for the ferret's own branch.
    // H3: the project and its pull requests beside the chat (one panel; the list of open PRs, the PR itself).
    panels: [
      panel(FERRET_PR_SLOT, { id: 'ferret-pr', order: 35 }),
      panel('ferret.side', { id: 'project-side', order: 21 }),
    ],
    // One merge card: a `%merge:owner/repo#7` of a ferret's own text, and the question a ferret's `gh pr merge` asks.
    renderers: [renderer('reference', { prefix: '%merge' })],
  },

  data: {
    // Private code (diffs): `0600` files in `0700` folders, bounded, deleted with the project or account.
    state: [PULLS_CACHE, WATCH_STATE, WEBHOOK_STATE, WEBHOOK_SECRETS.state],
    // E2: which projects are watched and which events notify.
    config: [PullsConfigDef],
    publishes: [PullsChanged],
    // A removed project or account takes its cache with it, at once (not on the next sweep).
    subscribes: [ProjectRemoved, ProjectChanged, GitAccountDisconnected],
  },

  // Private code: no ferret reaches the cache through any root.
  privacy: { private: ['cache', 'watch', 'webhooks.json', 'webhook-secrets.json'] },

  permissions: { roots: [], spawn: [], network: [] },
});
