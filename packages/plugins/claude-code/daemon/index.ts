import type { ConfigCollectionDef, ConfigFileDef } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { harnessProgramOf, launchStanding } from '@ferretry/plugin-logins/contract';
import { selectedComponents } from '@ferretry/plugin-runtimes/contract';
import { milliseconds } from '@ferretry/std';
import {
  CLAUDE_CODE_CONFIG,
  CLAUDE_CODE_DISCOVERY,
  CLAUDE_CODE_HOOKS,
  CLAUDE_CODE_SETTINGS,
  ClaudeCodeUpdateFinished,
  type Discovery,
  type HarnessConfig,
  type HarnessCliView,
  type HooksItem,
  type SettingsItem,
} from '../contract/index.ts';
import { claudePlaceRule } from '../contract/one-pair.ts';
import manifest from '../manifest.ts';
import { ClaudeHarness } from './adapters/claude-harness.ts';
import { CLAUDE_DIALOG_RULES, DIALOG_NUDGES } from './dialog-rules.ts';
import { FerretFormPane } from './adapters/ferret-form-pane.ts';
import { PaneDirectory } from './adapters/tmux-pane.ts';
import { pinnedClaude } from './adapters/pinned-claude.ts';
import { factsSource, hostFacts, locationSource, npmLatest, probe, spawnRun } from './adapters/update-ports.ts';
import { DialogAnswerService } from './lib/dialog/service.ts';
import { PermissionAnswerService } from './lib/permission/service.ts';
import { isConversationId } from './lib/harness/claude-path.ts';
import { fastStartDecision } from './lib/harness/fast-mode.ts';
import { claudeCodeDoctor } from './lib/harness/doctor.ts';
import { claudeSettingsPut } from './features/host-import/put.ts';
import { claudeKitWithInstaller } from './lib/runtimes-kit/installer.ts';
import { claudeHooksSource, claudeSettingsSource } from './lib/profile-components.ts';
import { ClaudeProjectApprovals } from './lib/project-approvals.ts';
import { ClaudeProjectSettings } from './lib/project-settings.ts';
import { dialogRoute, permissionRoute, promptRoute, updateStartRoute, updateViewRoute } from './lib/routes.ts';
import { HarnessUpdateService } from './lib/update/service.ts';

/** The product name the registry request names itself with. */
const PRODUCT = 'ferretry';

const configFile = CLAUDE_CODE_CONFIG as unknown as ConfigFileDef<HarnessConfig>;

/** What discovery last found, from a view (never the harness's sign-in files). */
const discoveryOf = (view: HarnessCliView, checkedAt: Discovery['checkedAt']): Discovery => ({
  format: 1,
  checkedAt,
  location: view.location,
  installed: view.installed,
  method: view.method,
});

/**
 * Claude Code's daemon half: the harness it provides to Ferrets, the update view others may read, and the three
 * governed answers (the update, the permission prompt, the harness dialog). It needs nothing; it reaches the
 * runner a ferret runs in only through the one Ferrets hands it at a start.
 *
 * `approvedProjectServers` is MCP's question "did this ferret's Claude approve, leave pending or DISABLE a project
 * server?", answered from this plugin's own ferret home through the same root the harness writes it with
 * (`agent-homes`, scoped to that ferret), so MCP holds no root over a harness home.
 */
export default implementDaemon(manifest, {
  build: ({ kernel, needs, uses }) => {
    const host = hostFacts(kernel.spawn);
    // The copy Ferretry installs itself (tick the harness, nothing on the machine): found after the config's own paths, before PATH.
    const pinned = pinnedClaude(kernel, undefined, { now: () => kernel.clock.nowMs() });
    const location = locationSource(kernel.spawn, () => kernel.config.file(configFile), host, { path: pinned.located });
    const inner = new HarnessUpdateService({
      location,
      facts: factsSource(kernel.spawn, host),
      probe: probe(kernel.spawn),
      latest: npmLatest(kernel.fetch, `${PRODUCT} (claude-code plugin)`),
      run: spawnRun(kernel.spawn),
      clock: { now: () => kernel.clock.nowMs() },
      checks: true,
    });
    // An update that ends is announced after its write.
    const update = {
      view: () => inner.view(),
      settled: () => inner.settled(),
      start: async (request: Parameters<HarnessUpdateService['start']>[0]) => {
        const view = await inner.start(request);
        void inner.settled().then(async () => {
          const job = (await inner.view()).job;
          if (job?.state === 'finished')
            kernel.events.publish(ClaudeCodeUpdateFinished, {
              outcome: job.report.outcome,
              finishedAt: job.report.finishedAt,
            });
        });
        return view;
      },
    };

    const panes = new PaneDirectory();
    // The ferret's own pane for the two answers: Ferrets' form seam, for either harness (nothing here names a tmux pane).
    const pane = new FerretFormPane(needs.ferrets);
    const sleep = async (ms: number): Promise<void> => await kernel.clock.sleep(milliseconds(ms));
    // The harness's own plain-name guard (`ClaudeHarness.home`): a multi-part id would name a folder inside another home.
    // The folders a write may land in, as Skills and MCP know them: registered projects and live managed worktrees.
    const projectSettings = new ClaudeProjectSettings(
      root => kernel.roots.root('project-files', { subfolder: root, within: root }),
      async () => [
        ...((await uses.projects.current()?.list()) ?? []).map(project => project.path),
        ...((await needs.ferrets.managedWorktrees?.()) ?? [])
          .filter(row => row.removedAt === undefined && row.unresolved === undefined)
          .map(row => row.path),
      ],
    );
    const approvals = new ClaudeProjectApprovals(
      ferret => {
        if (!isConversationId(ferret)) throw new Error('the ferret id must be one plain name');
        return kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
      },
      () => kernel.roots.root('agent-homes'),
      projectSettings,
    );
    const permission = new PermissionAnswerService(pane, sleep);
    const dialog = new DialogAnswerService(pane, sleep);

    const harness = new ClaudeHarness({
      selected: async runtime => await selectedComponents(uses.runtimes.current(), runtime),
      loginStanding: async launch =>
        await launchStanding(
          { logins: uses.logins.current(), runtimes: uses.runtimes.current() },
          launch,
          claudePlaceRule,
        ),
      roots: kernel.roots,
      config: kernel.config,
      state: kernel.state,
      spawn: kernel.spawn,
      clock: kernel.clock,
      redaction: kernel.redaction,
      location,
      probe: probe(kernel.spawn),
      update,
      panes,
      permission,
      dialog,
      // A pane draft's capture: the ferret's own pane through Ferrets' harness seam, the same door the answers use.
      replyPane: async ferret => {
        const read = await (await needs.ferrets.harness?.(ferret))?.replyPane?.();
        return read?.ok === true ? read.value : undefined;
      },
      hasProc: async () => (await host.platform()) === 'linux',
      newConversationId: () => crypto.randomUUID(),
      historyHome: async () => {
        const directory = await host.home();
        return directory.startsWith('/') ? `${directory.replace(/\/+$/u, '')}/.claude` : '';
      },
      warn: message => kernel.log.warn(message),
    });

    return {
      routes: {
        'GET /v1/claude-code/update': updateViewRoute(update),
        'POST /v1/claude-code/update': updateStartRoute(update),
        'GET /v1/ferrets/:ferretId/prompt': promptRoute(needs.ferrets),
        'POST /v1/ferrets/:ferretId/permission': permissionRoute(permission),
        'POST /v1/ferrets/:ferretId/dialog': dialogRoute(dialog),
      },
      // Which `claude` this host runs and by which rule (today's `claude` row), by the same location every start uses.
      doctor: { 'claude-code-paths': claudeCodeDoctor(() => location.locate()) },
      provides: {
        claudeCode: {
          view: async () => {
            const view = await update.view();
            await kernel.state.write(CLAUDE_CODE_DISCOVERY, discoveryOf(view, kernel.clock.now()));
            return view;
          },
          discovery: async () => {
            const read = await kernel.state.read(CLAUDE_CODE_DISCOVERY);
            return read.ok ? read.value : undefined;
          },
          approvedProjectServers: async query => await approvals.approvedProjectServers(query),
          toolsServerLoaded: async ferret => await approvals.toolsServerLoaded(ferret),
          approveProjectServer: async request => await projectSettings.approve(request),
        },
      },
      hooks: {
        'harnesses:claude-code': harness,
        'logins.harness-programs:claude-code': {
          locate: async () => harnessProgramOf(await location.locate()),
        },
        // Runtimes' read of the `settings` and `hooks` components a profile names for Claude: this plugin's own items,
        // live, no cache.
        'runtimes.components.settings.claude:components': {
          ...claudeSettingsSource(
            () => kernel.config.collection(CLAUDE_CODE_SETTINGS as ConfigCollectionDef<SettingsItem>),
            listener => kernel.config.watch(CLAUDE_CODE_SETTINGS, listener),
            {
              ...claudeKitWithInstaller(pinned.installer),
              // The mode Runtimes' launch facts show: the file a launch reads, live.
              permissionMode: () => (kernel.config.file(configFile)?.permissionMode === 'auto' ? 'auto' : 'skip'),
            },
          ),
          // The setup import's write of a settings item (r9 A6): this plugin writes its own file.
          put: claudeSettingsPut({
            def: CLAUDE_CODE_SETTINGS as ConfigCollectionDef<SettingsItem>,
            config: kernel.config,
          }),
        },
        'runtimes.components.hooks.claude:components': claudeHooksSource(
          () => kernel.config.collection(CLAUDE_CODE_HOOKS as ConfigCollectionDef<HooksItem>),
          listener => kernel.config.watch(CLAUDE_CODE_HOOKS, listener),
        ),
        // The Warden's read of the screens this plugin draws, and the one thing a ferret is told after one is declined.
        'warden.dialog-rules.claude:dialog-rules': { rules: CLAUDE_DIALOG_RULES, nudges: DIALOG_NUDGES },
        // A fast start on a model without fast mode is refused before anything is written (today's fyd start refusal);
        // a start that names no model is judged on the model its runtime would launch with, read through Runtimes.
        'start.decide': input => fastStartDecision(input, () => uses.runtimes.current()),
      },
    };
  },
});
