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
  CLAUDE_PACK_ENV,
  CLAUDE_TOKEN_HANDOFF_ENV,
  channelsOn,
  HOME_FILES,
  launchCommand,
  launchEffort,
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
    effort: launchEffort(spec.effort, inputs.settings),
    channels,
    dangerousRmWaiver: inputs.dangerousRmWaiver,
    conversation,
    readable: spec.readable,
    pin: projectPinOf(spec.parts),
    helpersOff: packOn(spec.parts),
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
    record: homeConversationRecord(conversation.id, spec.folder, conversation.project),
  };
}

/** The text of the home's conversation record (`HOME_FILES.conversation`): which conversation the ferret's reader opens, and where. */
export const homeConversationRecord = (id: string, cwd: string, project?: string): string =>
  `${JSON.stringify({ format: 1, id, cwd, ...(project === undefined ? {} : { project }) })}\n`;

/** The title of Claude Code's channel confirm; the terminals runner owns the full screen (its own copy of this one line). */
const DEV_CHANNELS_TITLE = 'WARNING: Loading development channels';

/**
 * Keeps the conversation's identity, checks the home once more, asks the runner and answers the channel confirm.
 * `report` says one plain sentence when the confirm could not be answered, so a drift of Claude's text is seen.
 */
export async function startClaudeRun(
  home: RootHandle,
  runner: Runner,
  ferret: FerretId,
  run: ClaudeRun,
  started: (handle: RunnerHandle) => void,
  report: (sentence: string) => void = () => undefined,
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
  // other dialog is left for a person. A pane that never shows it, or a runner that cannot look, changes nothing to the
  // start — but a failure, or the confirm still on screen unanswered, is REPORTED: the next drift of Claude's text must be seen.
  if (run.channels) await answerChannelConfirm(runner, running.value.handle, ferret, report);
  return ok({ running: running.value, harnessConversation: run.conversationId });
}

/** The one best-effort answer, with its two failures said aloud: a pane that could not be read, and a confirm left standing. */
async function answerChannelConfirm(
  runner: Runner,
  handle: RunnerHandle,
  ferret: FerretId,
  report: (sentence: string) => void,
): Promise<void> {
  if (runner.answerDevChannels === undefined) return;
  try {
    if ((await runner.answerDevChannels(handle, ferret)) !== 'absent') return;
    const screen = (await runner.lastScreen?.(handle, ferret)) ?? '';
    if (screen.includes(DEV_CHANNELS_TITLE))
      report(
        `Claude's development-channels confirm is on screen for ${ferret} but was not answered: its text is not one Ferretry knows`,
      );
  } catch (error) {
    report(
      `Ferretry could not answer Claude's development-channels confirm for ${ferret}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Whether Pack mode told this launch it is on: an environment part carries `FY_PACK=1` (`packs/daemon/lib/hooks.ts`). */
export const packOn = (parts: LaunchSpec['parts']): boolean =>
  parts.some(part => (part.kind === 'env' || part.kind === 'pane-env') && part.env[CLAUDE_PACK_ENV] === '1');
