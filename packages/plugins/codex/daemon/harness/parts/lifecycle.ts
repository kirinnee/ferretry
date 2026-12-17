import type { FerretId } from '@ferretry/kernel/contract';
import {
  compactionExtrasOf,
  type LaunchSpec,
  type Runner,
  type RunnerHandle,
  type RunSpec,
  type Started,
  type StartRefusal,
} from '@ferretry/core-ferrets/contract';
import { FERRETRY_MCP_SERVER } from '@ferretry/plugin-runtimes/contract';
import { err, ok, type Result } from '@ferretry/std';
import { buildCodexLaunchArgv, codexCompactPrompt, codexExecChain } from '../../lib/index.ts';
import { pinnedLaunchPrefix } from '../../lib/pinned.ts';
import { settingsFlags } from '../../lib/settings.ts';
import { CODEX_LAUNCH_SETTINGS, type HarnessConfig } from '../../../contract/index.ts';
import {
  CODEX_QUESTIONS_OFF,
  codexFixedArguments,
  codexPermissionArguments,
  codexToolsServerArguments,
} from '../../lib/fixed-layer.ts';
import { codexLaunchSettingsRecord } from '../../lib/launch-settings.ts';
import { codexCorrelationArguments } from '../../lib/transcript/rollout.ts';
import type { HarnessPart } from './context.ts';

/**
 * The servers the launch decides completely (`pin`), by name, as the config each is written with. Never the reserved
 * `ferretry` name: that server is the launch's own (`codexToolsServerArguments`), and a profile cannot supply one.
 */
export function pinnedMcpServers(parts: LaunchSpec['parts']): Record<string, unknown> {
  return Object.fromEntries(
    parts.flatMap(part =>
      part.kind === 'mcp' && part.pin === true && part.name !== FERRETRY_MCP_SERVER
        ? [[part.name, part.config] as const]
        : [],
    ),
  );
}

/** The Vault-resolved environment a launch passes on unopened. */
type ChildEnvironment = RunSpec['env'];

/** Starting, resuming and stopping a ferret through whichever runner Ferrets hands over. */
export const lifecyclePart: HarnessPart<'start' | 'resume' | 'stop'> = ({
  kernel,
  locate,
  permissionModeNow,
  settingsNow,
  hooksNow,
  rollouts,
  ensureHome,
  poolHistory,
  options,
}) => {
  /**
   * `CODEX_HOME` and `CODEX_SQLITE_HOME` are set by an `env` prefix: the Vault's environment is an opaque handle this
   * code cannot add to. Both are ALWAYS set, so a value the pane's own environment already carries can never decide where
   * Codex keeps its databases: `codex queue` reaches the running TUI only through one of them.
   */
  const command = async (
    spec: LaunchSpec,
    executable: string,
    permissionMode: HarnessConfig['permissionMode'],
    sqliteHome: string,
    resume?: string,
  ): Promise<readonly string[]> => {
    const items = await settingsNow(spec.runtime);
    // Priority is the paid tier: it goes on the argv only for a model the held catalog says has it. `false` (the default
    // tier) costs nothing extra, so it is passed as asked.
    const fast =
      spec.options?.fast === true && !(await options.fastVerified?.(spec.model)) ? undefined : spec.options?.fast;
    return [
      'env',
      `CODEX_HOME=${spec.home}`,
      `CODEX_SQLITE_HOME=${sqliteHome}`,
      // Ferretry's own copy needs its `codex-path` (rg, ...) first on PATH, as Codex's npm launcher puts it; no other copy does.
      ...pinnedLaunchPrefix(executable),
      ...buildCodexLaunchArgv({
        executable,
        settingsFlags: settingsFlags(items),
        mcpServers: pinnedMcpServers(spec.parts),
        compactPrompt: codexCompactPrompt(spec.ferret, compactionExtrasOf(spec.parts)),
        harnessFlags: [
          ...codexPermissionArguments(permissionMode),
          ...codexFixedArguments(permissionMode, spec.folder),
          ...codexCorrelationArguments(spec.home),
          ...CODEX_QUESTIONS_OFF,
          ...codexToolsServerArguments(options.fyCommand ?? 'fy'),
        ],
        ...(resume === undefined ? {} : { resume }),
        ...(spec.model === undefined ? {} : { model: spec.model }),
        ...(spec.effort === undefined ? {} : { effort: spec.effort }),
        // The recorded start's fast mode, on every launch (a start, a resume, a revive all rebuild the spec from the
        // ferret's details). Unset (or priority nobody verified) passes nothing, so Codex's own tier stays in charge.
        ...(fast === undefined ? {} : { fast }),
      }),
    ];
  };

  const launch = async (
    spec: LaunchSpec,
    runner: Runner,
    env: ChildEnvironment,
    harnessConversation?: string,
  ): Promise<Result<Started, StartRefusal>> => {
    // ONE read of the permission mode per launch: the argv and the record describe the same setting.
    const permissionMode = permissionModeNow();
    const location = await locate();
    if (location.outcome !== 'located') return err('unavailable');
    await ensureHome(spec);
    // The pool's database folder for a pooled ferret; Codex's own default (its home) otherwise, said out loud.
    const pooledSqlite = await poolHistory(spec.ferret);
    const argv = await command(spec, location.path, permissionMode, pooledSqlite ?? spec.home, harnessConversation);
    const execChain = codexExecChain(location.path);
    await rollouts.launched(spec, harnessConversation);
    await recordLaunchSettings(
      spec.ferret,
      permissionMode,
      spec.runtime,
      pooledSqlite === undefined ? 'own' : 'pooled',
    );
    const running =
      harnessConversation === undefined
        ? await runner.start({ ferret: spec.ferret, command: argv, cwd: spec.folder, env, execChain, harness: 'codex' })
        : await runner.resume(
            { ferret: spec.ferret, command: argv, cwd: spec.folder, env, execChain, harness: 'codex' },
            harnessConversation,
          );
    if (!running.ok) return running;
    // Codex mints its own conversation id after launch; Conversation finds it, so none is claimed here.
    return ok({ running: running.value, ...(harnessConversation === undefined ? {} : { harnessConversation }) });
  };

  /**
   * Records what this launch runs under, before the process starts (W2-c), where it put Codex's databases
   * (`CODEX_SQLITE_HOME`) included: the one place that decision is kept, read back by `inject`. A launch never fails over it: when the record cannot be
   * written, the one an earlier launch left is removed, so the answer for this process is `unknown` and never an older
   * launch's (an `inject` then types the message instead of queueing it into a database it cannot name).
   */
  const recordLaunchSettings = async (
    ferret: FerretId,
    permissionMode: HarnessConfig['permissionMode'],
    runtime: string | undefined,
    sqlite: 'pooled' | 'own',
  ): Promise<void> => {
    const record = codexLaunchSettingsRecord(
      permissionMode,
      await settingsNow(runtime),
      await hooksNow(runtime),
      runtime,
      sqlite,
    );
    try {
      await kernel.state.write(CODEX_LAUNCH_SETTINGS, record, ferret);
    } catch {
      try {
        await kernel.state.remove(CODEX_LAUNCH_SETTINGS, ferret);
        // A damaged record fails the write above (the kernel guard refuses to write over it) and the remove clears it:
        // write once more, so this launch is recorded and the answer is current now, not unknown until the next launch.
        await kernel.state.write(CODEX_LAUNCH_SETTINGS, record, ferret).catch(() => undefined);
      } catch {
        // Nothing more can be done: the read then finds whatever is left, and a damaged record reads as unknown.
      }
    }
  };

  return {
    start: async (spec, runner, env) => await launch(spec, runner, env),
    resume: async (spec, runner, env, harnessConversation) => await launch(spec, runner, env, harnessConversation),

    async stop(ferret: FerretId, handle: RunnerHandle, runner: Runner, how: 'polite' | 'now'): Promise<void> {
      try {
        // The handle is a pane id, which names another ferret's pane once the server has restarted: stop only THIS ferret's.
        await runner.stop(handle, how, ferret);
      } finally {
        // What was proved about this ferret's rollout is only a cache: a stopped ferret keeps none, and a read that
        // comes later proves it afresh.
        rollouts.forget(ferret);
      }
    },
  };
};
