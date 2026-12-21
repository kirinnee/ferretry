import { randomUUID } from 'node:crypto';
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
import {
  appServerSocketPath,
  protocolPaneCommand,
  protocolWorkspaceArguments,
  remoteAddress,
} from '../../lib/app-server/launch.ts';
import { pinnedLaunchPrefix } from '../../lib/pinned.ts';
import { settingsDocument, settingsFlags } from '../../lib/settings.ts';
import { CODEX_LAUNCH_SETTINGS, type CodexLaunchSettingsRecord, type HarnessConfig } from '../../../contract/index.ts';
import {
  CODEX_QUESTIONS_OFF,
  codexFixedArguments,
  codexPermissionArguments,
  codexToolsServerArguments,
} from '../../lib/fixed-layer.ts';
import { codexLaunchSettingsRecord } from '../../lib/launch-settings.ts';
import { codexSignalArguments } from '../../lib/signal-hook.ts';
import { codexCorrelationArguments, codexCorrelationServerArguments } from '../../lib/transcript/rollout.ts';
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

/** The two ways a Codex ferret is launched (`resolveChannel`): the plain TUI, or an app-server in the pane with the TUI joined to it. */
type LaunchChannel = NonNullable<CodexLaunchSettingsRecord['channel']>;

/** Where in the conversation file a launch begins (`CodexLaunchSettingsRecord['rollout']`). */
type CodexLaunchRollout = NonNullable<CodexLaunchSettingsRecord['rollout']>;

/** Starting, resuming and stopping a ferret through whichever runner Ferrets hands over. */
export const lifecyclePart: HarnessPart<'start' | 'resume' | 'stop'> = ({
  kernel,
  locate,
  probe,
  permissionModeNow,
  settingsNow,
  hooksNow,
  rollouts,
  uncommitted,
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
    channel: LaunchChannel,
    resume?: string,
  ): Promise<readonly string[]> => {
    const items = await settingsNow(spec.runtime);
    // Priority is the paid tier: it goes on the argv only for a model the held catalog says has it. `false` (the default
    // tier) costs nothing extra, so it is passed as asked.
    const fast =
      spec.options?.fast === true && !(await options.fastVerified?.(spec.model)) ? undefined : spec.options?.fast;
    // A failed version read removes optional signals, never the ability to launch Codex.
    let version: string | undefined;
    try {
      version = await probe.launchVersion?.(executable, kernel.clock);
    } catch {
      /* unknown capability: omit the optional hook overlay */
    }
    // The ONE builder, for the TUI and (through its configuration overrides) for the app-server of a protocol launch.
    const argv = buildCodexLaunchArgv({
      executable,
      settingsFlags: settingsFlags(items),
      mcpServers: pinnedMcpServers(spec.parts),
      compactPrompt: codexCompactPrompt(spec.ferret, compactionExtrasOf(spec.parts)),
      harnessFlags: [
        ...codexPermissionArguments(permissionMode),
        ...codexFixedArguments(permissionMode, spec.folder),
        // A TUI joined to a server refuses `--add-dir`: on a protocol launch the SERVER declares the root instead.
        ...(channel === 'protocol' ? [] : codexCorrelationArguments(spec.home)),
        ...CODEX_QUESTIONS_OFF,
        ...codexToolsServerArguments(options.fyCommand ?? 'fy'),
        ...codexSignalArguments(version, settingsFlags(items)),
      ],
      ...(resume === undefined ? {} : { resume }),
      ...(spec.model === undefined ? {} : { model: spec.model }),
      ...(spec.effort === undefined ? {} : { effort: spec.effort }),
      // The recorded start's fast mode, on every launch (a start, a resume, a revive all rebuild the spec from the
      // ferret's details). Unset (or priority nobody verified) passes nothing, so Codex's own tier stays in charge.
      ...(fast === undefined ? {} : { fast }),
      ...(channel === 'protocol' ? { remote: remoteAddress(appServerSocketPath(spec.home)) } : {}),
    });
    const workspace =
      channel === 'protocol'
        ? protocolWorkspaceArguments(
            argv,
            (settingsDocument(items).sandbox_workspace_write as { writable_roots?: unknown } | undefined)
              ?.writable_roots,
          )
        : undefined;
    return [
      'env',
      `CODEX_HOME=${spec.home}`,
      `CODEX_SQLITE_HOME=${sqliteHome}`,
      // Ferretry's own copy needs its `codex-path` (rg, ...) first on PATH, as Codex's npm launcher puts it; no other copy does.
      ...pinnedLaunchPrefix(executable),
      ...(workspace === undefined
        ? argv
        : protocolPaneCommand({
            argv: workspace.argv,
            serverArgv: argv,
            home: spec.home,
            serverOverrides: codexCorrelationServerArguments(spec.home, workspace.roots),
          })),
    ];
  };

  /** The channel this launch runs on. Total: no answer, a refusal or anything but `protocol` is `typed`, today's launch. */
  const channelNow = async (runtime: string | undefined): Promise<LaunchChannel> => {
    try {
      return (await options.channel?.(runtime)) === 'protocol' ? 'protocol' : 'typed';
    } catch {
      return 'typed';
    }
  };

  const launch = async (
    spec: LaunchSpec,
    runner: Runner,
    env: ChildEnvironment,
    harnessConversation?: string,
  ): Promise<Result<Started, StartRefusal>> => {
    await options.protocol?.threads.release(spec.ferret);
    // ONE read of the permission mode per launch: the argv and the record describe the same setting.
    const permissionMode = permissionModeNow();
    const location = await locate();
    if (location.outcome !== 'located') return err('unavailable');
    await ensureHome(spec);
    // The pool's database folder for a pooled ferret; Codex's own default (its home) otherwise, said out loud.
    const pooledSqlite = await poolHistory(spec.ferret);
    // Read FRESH at every launch (a start, a resume, a revive): a runtime changed since the last one is followed now.
    const requestedChannel = await channelNow(spec.runtime);
    // Remote resume restores the thread's saved approval policy ahead of the server's startup config (0.174.0),
    // and the remote TUI refuses explicit permission overrides. Until that path can enforce the CURRENT policy
    // before accepting input, resume/revive uses the Normal TUI, which takes our explicit permission flags.
    const channel = harnessConversation === undefined ? requestedChannel : 'typed';
    const argv = await command(
      spec,
      location.path,
      permissionMode,
      pooledSqlite ?? spec.home,
      channel,
      harnessConversation,
    );
    const execChain = codexExecChain(location.path);
    // Until this launch's record is committed no earlier launch's record may speak for the process about to start.
    uncommitted.add(spec.ferret);
    // The binding names this launch (the record below carries the same id), so a record of an earlier launch can never pass
    // for it, even when this launch's own record cannot be written and the daemon restarts.
    const launchId = randomUUID();
    const baselineComplete = await rollouts.launched(spec, harnessConversation, launchId);
    // Measured BEFORE the process starts, so everything it appends lands after the position.
    const rollout = await rolloutPosition(spec.ferret, harnessConversation, baselineComplete);
    await recordLaunchSettings(
      spec.ferret,
      permissionMode,
      spec.runtime,
      pooledSqlite === undefined ? 'own' : 'pooled',
      channel,
      rollout,
      launchId,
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
   * Where in the conversation file this launch begins: a fresh start has no file yet (everything it writes is after position
   * 0, but only when the baseline saw every rollout already there: one it missed could later be taken for this launch's, and
   * its calls would all sit after position 0); a resume appends to the conversation it names, from the length that file has
   * now. A file that cannot be measured is no position at all, and the record then proves no pane call.
   */
  const rolloutPosition = async (
    ferret: FerretId,
    native: string | undefined,
    baselineComplete: boolean,
  ): Promise<CodexLaunchRollout | undefined> => {
    if (native === undefined) return baselineComplete ? { position: 0 } : undefined;
    const length = await rollouts.committedLength(ferret, native);
    return length === undefined ? undefined : { conversation: native, position: length };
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
    channel: LaunchChannel,
    rollout: CodexLaunchRollout | undefined,
    launchId: string,
  ): Promise<void> => {
    const settings = codexLaunchSettingsRecord(
      permissionMode,
      await settingsNow(runtime),
      await hooksNow(runtime),
      runtime,
      sqlite,
      channel,
    );
    // `rollout` is the proof a rollout record was written by THIS process, taken before it starts: no clock is in it.
    const record = { ...settings, launchId, ...(rollout === undefined ? {} : { rollout }) };
    const committed = async (): Promise<boolean> => {
      try {
        await kernel.state.write(CODEX_LAUNCH_SETTINGS, record, ferret);
        return true;
      } catch {
        try {
          await kernel.state.remove(CODEX_LAUNCH_SETTINGS, ferret);
          // A damaged record fails the write above (the kernel guard refuses to write over it) and the remove clears it:
          // write once more, so this launch is recorded and the answer is current now, not unknown until the next launch.
          await kernel.state.write(CODEX_LAUNCH_SETTINGS, record, ferret);
          return true;
        } catch {
          // Nothing more can be done: whatever record is left (an earlier launch's, when the clear failed too) is NOT this
          // launch's, so it is never served for it: the ferret stays uncommitted until a later launch commits.
          return false;
        }
      }
    };
    if (await committed()) uncommitted.delete(ferret);
  };

  return {
    start: async (spec, runner, env) => await launch(spec, runner, env),
    resume: async (spec, runner, env, harnessConversation) => await launch(spec, runner, env, harnessConversation),

    async stop(ferret: FerretId, handle: RunnerHandle, runner: Runner, how: 'polite' | 'now'): Promise<void> {
      // Ferrets publishes `stopped` only AFTER the pane is killed, so until then it still says working or idle while the
      // conversation file holds a call nobody waits on. The launch proves nothing from here on (before the kill, whether or
      // not it then succeeds); a later launch that commits its record proves again.
      uncommitted.add(ferret);
      try {
        // The handle is a pane id, which names another ferret's pane once the server has restarted: stop only THIS ferret's.
        await runner.stop(handle, how, ferret);
      } finally {
        await options.protocol?.threads.release(ferret);
        // What was proved about this ferret's rollout is only a cache: a stopped ferret keeps none, and a read that
        // comes later proves it afresh.
        rollouts.forget(ferret);
      }
    },
  };
};
