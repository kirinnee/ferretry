import { definePlugin, route, settingsTab, verb } from '@ferretry/kernel/manifest';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretChanged, FerretsPort } from '@ferretry/core-ferrets/contract';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { PullsPort } from '@ferretry/plugin-pulls/contract';
import { AUDIT_KINDS, cap } from '@ferretry/core-gate/contract';
import { AUDIT_SKIP, GUARD_NONE, HousekeepingFile, TidyConfigDef, TidyPort, USE } from './contract/index.ts';

/**
 * Tidy (§2.3): cleans up what a stopped ferret left behind (its scratch), and plans one ferret's own clean-up of cards
 * nobody asked for. Routes are copied from today's `runtime/mounts/{scratch-gc,tidy}.ts`; the speed-up routes that
 * shared that module belong to Voice, and the housekeeping worker (credential and usage reads, rollout discovery) to
 * Usage, Logins and Codex.
 *
 * Beyond §2.4's map (needs the lead's yes): `needs: asks` (core) so the plan can read the calling ferret's own asks, and
 * `uses: board` (optional) for its cards and whether their board is on. Without Board, the plan route says so (503)
 * and the scratch sweep is unaffected.
 */
export default definePlugin({
  id: 'tidy',
  title: 'Tidy',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command', 'view'],

  needs: { ferrets: FerretsPort, asks: AsksPortV2 },
  uses: { board: BoardPort, projects: ProjectsPort, pulls: PullsPort },
  provides: { tidy: TidyPort },

  actions: {
    routes: [
      // The same disk-mapping read as U3: a project's checkouts can be outside its registered folder.
      route('GET /v1/tidy/worktrees/:project', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('filesystem', 'configure'),
        noStore: true,
        audit: AUDIT_SKIP.read,
        guard: GUARD_NONE,
      }),
      route('POST /v1/tidy/worktrees/:project/remove', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('filesystem', 'configure'),
        noStore: true,
        audit: { record: AUDIT_KINDS['worktree.removed'] },
        guard: GUARD_NONE,
      }),
      route('POST /v1/tidy/worktrees/:project/clean-merged', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('filesystem', 'configure'),
        noStore: true,
        audit: { record: AUDIT_KINDS['worktree.removed'] },
        guard: GUARD_NONE,
      }),
      route('GET /v1/gc', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: AUDIT_SKIP.read,
        guard: GUARD_NONE,
      }),
      route('POST /v1/gc', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: AUDIT_SKIP.sweep,
        guard: GUARD_NONE,
      }),
      route('POST /v1/tidy/close', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.fleet,
        noStore: true,
        audit: AUDIT_SKIP.close,
        guard: GUARD_NONE,
        naturallyIdempotent: 'closing an ask that is already closed changes nothing (the ask engine records one close)',
      }),
      route('POST /v1/tidy/plan', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.fleet,
        noStore: true,
        audit: AUDIT_SKIP.plan,
        guard: GUARD_NONE,
      }),
    ],
    cli: [
      verb('gc', {
        summary: 'reclaim the files stopped ferrets left behind, once past the wait (daemon data is never touched)',
        args: [],
        options: [
          { flag: '--dry-run', help: 'print what would be freed and why, without deleting anything' },
          { flag: '--limit <count>', help: 'sessions to consider in a dry run' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('tidy', {
        summary:
          'drop your own tasks nobody asked for and close your own asks that only track work (dry run unless --yes; the owner names a ferret with --ferret <id>)',
        args: [],
        options: [
          { flag: '--yes', help: 'do it: drop the tasks and close the items listed' },
          { flag: '--reason <why>', help: 'the reason written on every task dropped and item closed' },
          { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
          { flag: '--ferret <id>', help: 'the ferret to tidy: the owner names it here (a ferret tidies only itself)' },
          { flag: '--json', help: 'print the plan (and, with --yes, the result) as JSON' },
        ],
      }),
    ],
  },

  ui: {
    settings: [settingsTab('tidy', { icon: 'archive', group: 'advanced', label: 'Tidy', order: 70 })],
  },

  data: {
    state: [HousekeepingFile],
    config: [TidyConfigDef],
    readModels: ['totals'],
  },

  hooks: { takes: [{ hook: FerretChanged }] },

  permissions: { roots: ['worktrees'] },
});
