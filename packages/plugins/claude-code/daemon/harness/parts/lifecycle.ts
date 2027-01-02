import type {
  HarnessInstall,
  HarnessMissing,
  LaunchSpec,
  Runner,
  RunnerHandle,
  Started,
  StartRefusal,
  UpdateResult,
} from '@ferretry/core-ferrets/contract';
import type { ChildEnvironment, ConfigFileDef, FerretId } from '@ferretry/kernel/contract';
import { CLAUDE_CODE_CONFIG, type HarnessConfig } from '../../../contract/index.ts';
import { autoPermissionModeRefusal } from '../../adapters/update-ports.ts';
import { err, type Result } from '@ferretry/std';
import { isConversationId } from '../../lib/harness/claude-path.ts';
import { claudeRun, claudeTokenLogin, startClaudeRun } from '../../lib/harness/run.ts';
import { HarnessUpdateRefusal } from '../../lib/update/service.ts';
import { type ClaudeCore, claudeHome, type Serves } from './core.ts';
import { resumableAs, resumeRefusalOf } from './account.ts';
import { forgetTranscriptBinding } from './transcript.ts';
import { prepareHomeFrom } from './home.ts';
import { launchInputs, recordLaunchSettings } from './launch-settings.ts';
import { clearStartFiles } from './start-files.ts';

/**
 * How the row BEGINS with which Claude Code (seen at 2.1.353) says that Ctrl-C is wanted once more: at its prompt it then exits, over a dialog of its own it
 * closes that. It says so for less than a second. At work the first Ctrl-C only ends the turn and nothing is asked.
 */
const ASKS_AGAIN = ['ctrl+c again to exit', 'ctrl+c again to close'];

export const lifecyclePart = (
  core: ClaudeCore,
): Serves<
  'asksFirst' | 'autoLaunchRefusal' | 'discover' | 'resume' | 'resumeRefusal' | 'start' | 'stop' | 'update'
> => {
  async function discover(): Promise<HarnessInstall | HarnessMissing> {
    const location = await core.deps.location.locate();
    if (location.outcome === 'absent')
      return { found: false, reason: `claude was not found (looked in: ${location.searched.join(', ')})` };
    if (location.outcome === 'override-absent')
      return { found: false, reason: `${location.declaredBy} names ${location.path}, but ${location.reason}` };
    const version = await core.deps.probe.version(location.path);
    if (version.state !== 'ok') return { found: false, reason: `claude at ${location.path}: ${version.reason}` };
    return { found: true, binary: location.path, version: version.version };
  }

  async function launch(
    spec: LaunchSpec,
    runner: Runner,
    env: ChildEnvironment,
    conversation: { readonly kind: 'new' | 'resume'; readonly id: string },
  ): Promise<Result<Started, StartRefusal>> {
    if (!isConversationId(conversation.id)) throw new Error('the conversation id must be one plain name (S45)');
    const found = await discover();
    if (!found.found) return err('unavailable');
    // ONE read of the configuration per launch: the home, the argv and the record all describe the same settings, so a
    // reload between them cannot leave a record that differs from what the process runs on.
    const inputs = await launchInputs(core, spec.runtime, spec.login);
    const tokenLogin = claudeTokenLogin(env);
    // Without /proc the pane would stop at its own check after the token reached it: refuse here, before anything is started.
    if (tokenLogin && !((await core.deps.hasProc?.()) ?? false)) return err('unavailable');
    await prepareHomeFrom(core, spec, { ...inputs, tokenLogin }, found.version);
    // A resume on another Claude account (a move, or a runtime switched to another login) resumes a copy that account owns,
    // or is refused here: Claude Code would stop at "This session belongs to another account". Nothing is started yet.
    const resumed =
      conversation.kind === 'resume'
        ? { kind: 'resume' as const, ...(await resumableAs(core, spec, conversation.id)) }
        : conversation;
    if (resumed.kind === 'resume') await clearStartFiles(core, spec.ferret, resumed.id);
    const run = claudeRun({ spec, env, binary: found.binary, inputs, tokenLogin, conversation: resumed });
    await recordLaunchSettings(core, spec.ferret, inputs);
    const started = await startClaudeRun(
      claudeHome(core, spec.ferret),
      runner,
      spec.ferret,
      run,
      handle => core.deps.panes.remember(spec.ferret, handle),
      sentence => core.deps.warn?.(sentence),
    );
    // The conversation this pane writes may be a copy under another id: its transcript is read at the NEW file from now on.
    forgetTranscriptBinding(core, spec.ferret);
    return started;
  }

  return {
    discover,

    asksFirst: () =>
      core.deps.config.file(CLAUDE_CODE_CONFIG as ConfigFileDef<HarnessConfig>)?.permissionMode === 'auto',

    async autoLaunchRefusal() {
      const config = core.deps.config.file(CLAUDE_CODE_CONFIG as ConfigFileDef<HarnessConfig>);
      if (config?.permissionMode !== 'auto') return undefined;
      const location = await core.deps.location.locate();
      if (location.outcome !== 'located') throw new Error('Claude Code could not be found');
      return await autoPermissionModeRefusal(core.deps.spawn, location.path);
    },

    async update(): Promise<UpdateResult> {
      try {
        await core.deps.update.start({});
        await core.deps.update.settled();
      } catch (error) {
        if (error instanceof HarnessUpdateRefusal) return { updated: false, sentence: error.message };
        throw error;
      }
      const job = (await core.deps.update.view()).job;
      if (job?.state !== 'finished') return { updated: false, sentence: 'The update did not finish.' };
      const report = job.report;
      return {
        updated: report.outcome === 'succeeded',
        ...(report.to === undefined ? {} : { version: report.to }),
        sentence: report.message,
      };
    },

    async start(spec: LaunchSpec, runner: Runner, env: ChildEnvironment): Promise<Result<Started, StartRefusal>> {
      return await launch(spec, runner, env, { kind: 'new', id: core.deps.newConversationId() });
    },

    async resume(
      spec: LaunchSpec,
      runner: Runner,
      env: ChildEnvironment,
      harnessConversation: string,
    ): Promise<Result<Started, StartRefusal>> {
      return await launch(spec, runner, env, { kind: 'resume', id: harnessConversation });
    },

    async resumeRefusal(spec: LaunchSpec, harnessConversation: string): Promise<string | undefined> {
      return await resumeRefusalOf(core, spec, harnessConversation);
    },

    async stop(ferret: FerretId, handle: RunnerHandle, runner: Runner, how: 'polite' | 'now'): Promise<void> {
      core.deps.panes.remember(ferret, handle);
      // The handle is a pane id, which names another ferret's pane once the server has restarted: stop only THIS ferret's.
      try {
        await runner.stop(handle, how, ferret, ASKS_AGAIN);
      } finally {
        // A stop that throws must not leave a stale record of this ferret's pane behind.
        core.deps.panes.forget(ferret);
      }
    },
  };
};
