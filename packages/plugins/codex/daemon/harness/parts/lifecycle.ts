import { randomUUID } from 'node:crypto';
import type { FerretId, RootHandle } from '@ferretry/kernel/contract';
import {
  LaunchRefusal,
  type LaunchSpec,
  type Runner,
  type RunnerHandle,
  type RunSpec,
  type Started,
  type StartRefusal,
} from '@ferretry/core-ferrets/contract';
import { FERRETRY_MCP_SERVER } from '@ferretry/plugin-runtimes/contract';
import { err, ok, type Result } from '@ferretry/std';
import { buildCodexLaunchArgv, CODEX_COMPACT_PROMPT_FILE, codexExecChain } from '../../lib/index.ts';
import {
  appServerSocketPath,
  protocolPaneScript,
  protocolWorkspaceArguments,
  remoteAddress,
  shellQuote,
} from '../../lib/app-server/launch.ts';
import {
  START_FILE_NAMES,
  START_FILES_FOLDER_NAME,
  startFilePrefix,
  startFileLines,
  startFiles,
  startFilesFolder,
  startFilesRefusal,
} from '../../lib/start-files.ts';
import { pinnedLaunchPrefix } from '../../lib/pinned.ts';
import { providerFlags, recordedProviderFlags } from '../../lib/provider-flags.ts';
import { removeSnapshotFolder } from '../../lib/snapshot-folder.ts';
import type { CodexLoginProvider } from '@ferretry/plugin-logins/contract';
import {
  finishLaunchSettings,
  mcpPartsForSettings,
  omittedMcpNames,
  settingsDocument,
  settingsFlags,
  settingsNameStartFiles,
  settingsForLaunch,
} from '../../lib/settings.ts';
import type { CodexLaunchSettingsRecord, HarnessConfig, SettingsItem } from '../../../contract/index.ts';
import {
  CODEX_QUESTIONS_OFF,
  codexFixedArguments,
  codexPermissionArguments,
  codexToolsServerArguments,
} from '../../lib/fixed-layer.ts';
import { codexLaunchSettingsRecord } from '../../lib/launch-settings.ts';
import { codexSignalArguments } from '../../lib/signal-hook.ts';
import { codexCorrelationArguments, codexCorrelationServerArguments } from '../../lib/transcript/rollout.ts';
import { type CodexLaunchRollout, commitLaunchRecord, rolloutPosition } from '../launch-record.ts';
import type { HarnessPart } from './context.ts';
import { paneScriptWords } from './pane-script.ts';

/**
 * The servers the launch decides completely (`pin`), by name, as the config each is written with. Never the reserved
 * `ferretry` name: that server is the launch's own (`codexToolsServerArguments`), and a profile cannot supply one.
 */
export function pinnedMcpServers(
  parts: LaunchSpec['parts'],
  items: ReadonlyMap<string, SettingsItem> = new Map(),
): Record<string, unknown> {
  return Object.fromEntries(
    mcpPartsForSettings(parts, items).flatMap(part =>
      part.kind === 'mcp' && part.pin === true && part.name !== FERRETRY_MCP_SERVER
        ? [[part.name, part.config] as const]
        : [],
    ),
  );
}

type LoginProvider = Extract<CodexLoginProvider, { kind: 'provider' | 'secrets' }>;

/** The Vault-resolved environment a launch passes on unopened. */
type ChildEnvironment = RunSpec['env'];

/** The two ways a Codex ferret is launched (`resolveChannel`): the plain TUI, or an app-server in the pane with the TUI joined to it. */
type LaunchChannel = NonNullable<CodexLaunchSettingsRecord['channel']>;

/** Starting, resuming and stopping a ferret through whichever runner Ferrets hands over. */
export const lifecyclePart: HarnessPart<'start' | 'resume' | 'stop'> = context => {
  const {
    kernel,
    locate,
    probe,
    permissionModeNow,
    startFilesNow,
    hooksNow,
    rollouts,
    uncommitted,
    ensureHome,
    poolHistory,
    say,
    options,
  } = context;
  /**
   * Whether this launch hands Ferretry's own shell start files over (`lib/start-files.ts`), and ONE log line that says which and why
   * not. Always, unless the switch is off, the chosen settings name `ZDOTDIR`, `BASH_ENV` or the whole `shell_environment_policy.set`,
   * the launch has no folder of Ferretry's own to put first, or the four files could not be written whole into the ferret's own home
   * and read back right. Anything else than "all four right" hands over NOTHING: the launch is then plain Codex, byte for byte, and
   * never a refused start. Written at EVERY launch (a start, a resume, a revive), so a file somebody damaged is made again.
   */
  const handsStartFiles = async (spec: LaunchSpec, items: ReadonlyMap<string, SettingsItem>): Promise<boolean> => {
    const said = (why: string | undefined): boolean => {
      if (why === undefined)
        kernel.log.debug("Codex ferret starts with Ferretry's own shell start files", { ferret: spec.ferret });
      else kernel.log.info(`Codex ferret starts as plain Codex: ${why}`, { ferret: spec.ferret });
      return why === undefined;
    };
    if (!startFilesNow()) return said('the startFiles switch in config/harness-codex.yaml is off');
    if (settingsNameStartFiles(items))
      return said(
        'the chosen settings name ZDOTDIR, BASH_ENV, the whole shell_environment_policy.set, or filter names with include_only or filters.include',
      );
    const own = [...new Set(spec.parts.flatMap(part => (part.kind === 'pane-env' ? (part.pathPrepend ?? []) : [])))];
    const refusal = startFilesRefusal(own, startFilesFolder(spec.home));
    if (refusal !== undefined) return said(refusal);
    try {
      const home = await ensureHome(spec);
      const folder = home.resolve(START_FILES_FOLDER_NAME);
      if (!folder.ok) return said(`the folder for the start files could not be placed: ${folder.error}`);
      const found = await home.lstat(folder.value);
      if (found !== undefined && found.kind !== 'directory')
        return said('something else than a folder stands where the start files go');
      await home.makeDirectory(folder.value, { mode: 0o700 });
      const texts = startFiles({ own: own.join(':'), dir: startFilesFolder(spec.home) });
      const files = [];
      for (const name of START_FILE_NAMES) {
        const file = home.resolve(`${START_FILES_FOLDER_NAME}/${name}`);
        if (!file.ok) return said(`the start file ${name} could not be placed: ${file.error}`);
        files.push({ name, path: file.value, text: texts[name] ?? '' });
      }
      for (const file of files) await home.publish(file.path, new TextEncoder().encode(file.text), { mode: 0o600 });
      for (const file of files)
        if ((await home.readText(file.path)) !== file.text)
          return said(`the start file ${file.name} reads back different from what was written`);
      return said(undefined);
    } catch (error) {
      return said(`the start files could not be written (${error instanceof Error ? error.message : 'unknown'})`);
    }
  };

  /**
   * The file with the compaction prompt `prepareHome` wrote, or nothing when it is not there: Codex does not start on a missing one, so
   * the launch then leaves Codex's own prompt in charge and says so.
   */
  const compactPromptFile = async (home: RootHandle, ferret: FerretId): Promise<string | undefined> => {
    try {
      const file = home.resolve(CODEX_COMPACT_PROMPT_FILE);
      if (file.ok && (await home.lstat(file.value))?.kind === 'file') return file.value;
    } catch {
      /* said below: a look that fails must never refuse a start */
    }
    say(
      `Ferret ${ferret} starts with Codex's own compaction prompt: the file with Ferretry's is not in its Codex home.`,
    );
    return undefined;
  };

  /**
   * The model provider this launch's LOGIN has of its own (a key made in the app), read ONCE per launch (a start, a resume, a revive),
   * fresh: the argv and the launch record are both made from this one answer, so a login edited in between can never make the record
   * say what the process does not run on. A base URL whose `{VARIABLE}` the login does not set refuses the launch in the provider's own
   * words. A read that fails starts the ferret as a plain login would, and says so (never a value).
   */
  const loginProviderNow = async (spec: LaunchSpec): Promise<LoginProvider | undefined> => {
    let provider: Awaited<ReturnType<NonNullable<typeof options.loginProvider>>>;
    try {
      provider = await options.loginProvider?.(spec.login, spec.runtime);
    } catch {
      kernel.log.info("Codex ferret starts without its login's own provider: the login could not be read", {
        ferret: spec.ferret,
      });
      return undefined;
    }
    if (provider === undefined) return undefined;
    if (provider.kind === 'problem') throw new LaunchRefusal(`the ferret was not started: ${provider.problem}`);
    return provider;
  };

  /**
   * Removes the ferret's own `shell_snapshots` folder (Codex's copy of its shell environment, written at every start; earlier launches
   * of a login with its own key left the key in it, and a ferret since moved to another login still holds it). Codex writes a new one at the next start, so nothing is lost. Only ever the
   * ferret's own home, only that one name; a failure is said (never a value) and never stops a launch.
   */
  const clearSnapshots = async (home: RootHandle, ferret: FerretId): Promise<void> => {
    try {
      await removeSnapshotFolder(home);
    } catch (error) {
      kernel.log.warn("a Codex ferret's old shell snapshots could not be removed", {
        ferret,
        reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown',
      });
    }
  };

  /** What that provider adds to this launch beside the profile's settings (pure). */
  const providerAdds = (
    login: LoginProvider | undefined,
    spec: LaunchSpec,
    items: ReadonlyMap<string, SettingsItem>,
  ) =>
    login === undefined
      ? undefined
      : providerFlags(login, { document: settingsDocument(items), flags: settingsFlags(items) }, spec.model);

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
    promptFile: string | undefined,
    channel: LaunchChannel,
    login: LoginProvider | undefined,
    resume?: string,
  ): Promise<readonly string[]> => {
    const items = await settingsForLaunch(context, spec);
    // Priority is the paid tier: it goes on the argv only for a model the held catalog says has it. `false` (the default
    // tier) costs nothing extra, so it is passed as asked.
    const fast =
      spec.options?.fast === true && !(await options.fastVerified?.(spec.model)) ? undefined : spec.options?.fast;
    const signals = options.signalHooksTrusted?.() === true;
    // A failed version read removes optional signals, never the ability to launch Codex.
    let version: string | undefined;
    try {
      if (signals) version = await probe.launchVersion?.(executable, kernel.clock);
    } catch {
      /* unknown capability: omit the optional hook overlay */
    }
    const provider = providerAdds(login, spec, items);
    const handed = await handsStartFiles(spec, items);
    const compactAt = spec.parts.flatMap(part => (part.kind === 'compact' ? [part.at] : [])).at(-1);
    // The ONE builder, for the TUI and (through its configuration overrides) for the app-server of a protocol launch.
    const argv = buildCodexLaunchArgv({
      executable,
      ...(provider === undefined ? {} : { providerFlags: [...provider.args, ...provider.modelArgs] }),
      settingsFlags: settingsFlags(items),
      mcpServers: pinnedMcpServers(spec.parts, items),
      ...(promptFile === undefined ? {} : { compactPromptFile: promptFile }),
      harnessFlags: [
        ...codexPermissionArguments(permissionMode),
        ...codexFixedArguments(permissionMode, spec.folder),
        // A TUI joined to a server refuses `--add-dir`: on a protocol launch the SERVER declares the root instead.
        ...(channel === 'protocol' ? [] : codexCorrelationArguments(spec.home)),
        ...CODEX_QUESTIONS_OFF,
        ...codexToolsServerArguments(options.fyCommand ?? 'fy'),
        ...(signals ? codexSignalArguments(version, settingsFlags(items)) : []),
        // LAST: the login's own KEY stays out of the files Codex writes and the commands it runs (`keyKeepOutFlags`).
        ...(provider?.keepOut ?? []),
      ],
      ...(resume === undefined ? {} : { resume }),
      ...(spec.model === undefined ? {} : { model: spec.model }),
      ...(spec.effort === undefined ? {} : { effort: spec.effort }),
      // The recorded start's fast mode, on every launch (a start, a resume, a revive all rebuild the spec from the
      // ferret's details). Unset (or priority nobody verified) passes nothing, so Codex's own tier stays in charge.
      ...(fast === undefined ? {} : { fast }),
      ...(compactAt === undefined ? {} : { compactAt }),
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
      // Without it bash takes the sandbox's socket on its input for a remote login, reads .bashrc again at every command and never reads our file.
      ...(handed ? ['SHLVL=1'] : []),
      // Ferretry's own copy needs its `codex-path` (rg, ...) first on PATH, as Codex's npm launcher puts it; no other copy does.
      ...pinnedLaunchPrefix(executable),
      ...(handed && workspace === undefined ? startFilePrefix(startFilesFolder(spec.home)) : []),
      ...(workspace === undefined
        ? argv
        : await paneScriptWords(
            async () => await ensureHome(spec),
            protocolPaneScript({
              argv: workspace.argv,
              serverArgv: argv,
              home: spec.home,
              serverOverrides: codexCorrelationServerArguments(spec.home, workspace.roots),
              ...(handed ? { startFiles: startFileLines(shellQuote(startFilesFolder(spec.home))) } : {}),
            }),
            why =>
              kernel.log.warn(
                `A Codex ferret's start script stands on its command line: its file could not be written (${why})`,
                {
                  ferret: spec.ferret,
                },
              ),
          )),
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
    const home = await ensureHome(spec);
    // The pool's database folder for a pooled ferret; Codex's own default (its home) otherwise, said out loud.
    const pooledSqlite = await poolHistory(spec.ferret);
    // Read FRESH at every launch (a start, a resume, a revive): a runtime changed since the last one is followed now.
    const requestedChannel = await channelNow(spec.runtime);
    // Remote resume restores the thread's saved approval policy ahead of the server's startup config (0.174.0),
    // and the remote TUI refuses explicit permission overrides. Until that path can enforce the CURRENT policy
    // before accepting input, resume/revive uses the Normal TUI, which takes our explicit permission flags.
    const channel = harnessConversation === undefined ? requestedChannel : 'typed';
    // ONE read of the login's own provider per launch: the argv and the record are made from the same answer.
    const login = await loginProviderNow(spec);
    // EVERY launch, whatever the login hands now: a ferret moved from a key login to a sign-in keeps the old snapshot file with the key
    // otherwise. The files an earlier launch left go BEFORE Codex starts; Codex writes a new one.
    await clearSnapshots(home, spec.ferret);
    const argv = await command(
      spec,
      location.path,
      permissionMode,
      pooledSqlite ?? spec.home,
      await compactPromptFile(home, spec.ferret),
      channel,
      login,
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
    const rollout = await rolloutPosition(rollouts, spec.ferret, harnessConversation, baselineComplete);
    await recordLaunchSettings(
      spec,
      permissionMode,
      pooledSqlite === undefined ? 'own' : 'pooled',
      channel,
      rollout,
      launchId,
      login,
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
    spec: LaunchSpec,
    permissionMode: HarnessConfig['permissionMode'],
    sqlite: 'pooled' | 'own',
    channel: LaunchChannel,
    rollout: CodexLaunchRollout | undefined,
    launchId: string,
    login: LoginProvider | undefined,
  ): Promise<void> => {
    const items = await settingsForLaunch(context, spec);
    // The same provider the argv was built with (its flags only: the model is a run property, left out of the fingerprint). A launch
    // with no runtime has none to look the login up by when a later look compares, so its record carries none (never "relaunch needed" for ever).
    const provider = spec.runtime === undefined ? undefined : providerAdds(login, spec, items);
    const settings = codexLaunchSettingsRecord(
      permissionMode,
      items,
      await hooksNow(spec.runtime),
      spec.runtime,
      sqlite,
      channel,
      recordedProviderFlags(provider),
    );
    // `rollout` is the proof a rollout record was written by THIS process, taken before it starts: no clock is in it.
    const record = {
      ...settings,
      launchId,
      omittedMcpNames: [...omittedMcpNames(spec.parts, items)],
      ...(rollout === undefined ? {} : { rollout }),
    };
    if (await commitLaunchRecord(kernel.state, record, spec.ferret)) uncommitted.delete(spec.ferret);
  };

  return {
    start: async (spec, runner, env) => {
      try {
        return await launch(spec, runner, env);
      } finally {
        finishLaunchSettings(context, spec);
      }
    },
    resume: async (spec, runner, env, harnessConversation) => {
      try {
        return await launch(spec, runner, env, harnessConversation);
      } finally {
        finishLaunchSettings(context, spec);
      }
    },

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
