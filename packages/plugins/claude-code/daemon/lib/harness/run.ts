/**
 * How Claude is started once its home is ready, for whoever starts it on this machine: what the runner is handed, and the
 * order it happens in. The home handle and the runner come in with the call.
 */
import type { LaunchSpec, RunSpec, Runner, Started, StartRefusal } from '@ferretry/core-ferrets/contract';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import type { ChildEnvironment, FerretId, RootHandle } from '@ferretry/kernel/contract';
import { ok, type Result } from '@ferretry/std';
import { API_KEY_SEED_SHELL } from './api-key-seed.ts';
import { isConversationId } from './claude-path.ts';
import { fenced, requirePrivateChain } from './home-files.ts';
import {
  CLAUDE_TOKEN_HANDOFF_ENV,
  channelsOn,
  HOME_FILES,
  launchCommand,
  projectPinOf,
  settingsFlags,
} from './launch.ts';
import type { LaunchSettingsInputs } from './launch-settings.ts';

/** Whether the login hands Claude a 1-year token (its name is in the launch environment; the value never is here). */
export const claudeTokenLogin = (env: ChildEnvironment): boolean => env.names.includes(CLAUDE_TOKEN_HANDOFF_ENV);

interface ClaudeRunInput {
  readonly spec: LaunchSpec;
  readonly env: ChildEnvironment;
  readonly binary: string;
  readonly inputs: LaunchSettingsInputs & { readonly channels?: boolean; readonly dangerousRmWaiver: boolean };
  readonly tokenLogin: boolean;
  /** `project`: the project folder Claude keys a resumed copy by when it is not the spelling of the launch folder. */
  readonly conversation: { readonly kind: 'new' | 'resume'; readonly id: string; readonly project?: string };
}

interface ClaudeRun {
  readonly start: RunSpec;
  readonly channels: boolean;
  readonly conversationId: string;
  /** What the home keeps so a fresh daemon reads the same exact transcript. */
  readonly record: string;
}

export function claudeRun({ spec, env, binary, inputs, tokenLogin, conversation }: ClaudeRunInput): ClaudeRun {
  if (!isConversationId(conversation.id)) throw new Error('the conversation id must be one plain name (S45)');
  const channels = channelsOn(inputs.channels, spec.parts);
  const command = launchCommand({
    binary,
    tokenLogin,
    flags: settingsFlags(inputs.settings),
    home: spec.home,
    permissionMode: inputs.permissionMode,
    model: spec.model,
    channels,
    dangerousRmWaiver: inputs.dangerousRmWaiver,
    conversation,
    readable: spec.readable,
    pin: projectPinOf(spec.parts),
  });
  // What the pane runs as it execs on: `env`, the seed shell, then Claude (a first turn is typed only into that chain).
  const execChain = [API_KEY_SEED_SHELL, binary].map(path => path.slice(path.lastIndexOf('/') + 1));
  return {
    start: {
      ferret: spec.ferret,
      command,
      cwd: spec.folder,
      env,
      // The token's name leaves the tmux SESSION environment as soon as the pane exists (the pane's own shell clears it too).
      ...(tokenLogin ? { sessionScrub: [CLAUDE_TOKEN_HANDOFF_ENV] } : {}),
      execChain: ['env', ...execChain],
      harness: 'claude-code',
    },
    channels,
    conversationId: conversation.id,
    record: `${JSON.stringify({ format: 1, id: conversation.id, cwd: spec.folder, ...(conversation.project === undefined ? {} : { project: conversation.project }) })}\n`,
  };
}

/** Keeps the conversation's identity, checks the home once more, asks the runner and answers the channel confirm. */
export async function startClaudeRun(
  home: RootHandle,
  runner: Runner,
  ferret: FerretId,
  run: ClaudeRun,
  started: (handle: RunnerHandle) => void,
): Promise<Result<Started, StartRefusal>> {
  await home.writeText(fenced(home.resolve(HOME_FILES.conversation)), run.record);
  // Checked again immediately before the runner is asked: a folder made writable since the write is seen here.
  await requirePrivateChain(home);
  const running = await runner.start(run.start);
  if (!running.ok) return running;
  started(running.value.handle);
  // Loading Ferretry's channel makes Claude Code ask "Loading development channels" on EVERY launch. Only a first turn's
  // delivery answered it, so a ferret started with no prompt (the app's New ferret) sat at that confirm and every
  // message sent to it was held behind it. It is answered here, before the start is reported, and nothing else is: any
  // other dialog is left for a person. A pane that never shows it, or a runner that cannot look, changes nothing.
  if (run.channels) await runner.answerDevChannels?.(running.value.handle, ferret).catch(() => undefined);
  return ok({ running: running.value, harnessConversation: run.conversationId });
}
