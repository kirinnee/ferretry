/**
 * A CLAUDE CODE LAUNCH ON A LINKED MACHINE (FT-24 part b), built there from named choices: the command is the daemon
 * builder's, and the home holds only what these choices and this machine say. No tool server, hook, skill or setting of
 * anybody's comes with it, and the sign-in is that machine's own, read where Claude keeps it: nothing is copied.
 */
import { HOST_START_GRAMMAR } from '@ferretry/core-ferrets/contract';
import type { LinkedLaunch, LinkedLaunchHalf, LinkedLaunchInput } from '@ferretry/kernel/contract';
import { fixedLayer } from '../daemon/lib/harness/fixed-layer.ts';
import { HOME_FILES, launchCommand, settingsDocument } from '../daemon/lib/harness/launch.ts';

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** Where this machine's Claude keeps its sign-in: empty is Claude's own default place, never that place spelled out. */
const signInStore = (environment: LinkedLaunchInput['hostEnvironment']): string => {
  const named = environment.CLAUDE_CONFIG_DIR;
  return named?.startsWith('/') === true ? named : '';
};

/** The first choice that could not stand on a command line. Checked here again: this is the last place before one. */
const unfit = (input: LinkedLaunchInput): string | undefined => {
  if (input.model !== undefined && !HOST_START_GRAMMAR.model.test(input.model)) return 'model';
  if (input.effort !== undefined && !HOST_START_GRAMMAR.effort.test(input.effort)) return 'effort';
  if (!HOST_START_GRAMMAR.conversation.test(input.conversation.id)) return 'conversation id';
  return undefined;
};

async function build(input: LinkedLaunchInput): Promise<LinkedLaunch> {
  const bad = unfit(input);
  if (bad !== undefined) return { failed: `the ${bad} is not one this machine takes` };
  const binary = input.which('claude');
  if (binary === undefined) return { failed: 'Claude Code is not installed on that machine' };
  // Ask before anything risky, whoever the ferret is: nobody on this machine chose to waive that.
  const fixed = fixedLayer('auto', input.cwd);
  const { hooks: _daemonHooks, ...overlay } = fixed.overlay;
  const settings = {
    ...settingsDocument({ settings: new Map(), hooks: new Map(), effort: input.effort }),
    ...fixed.settings,
  };
  await input.write(HOME_FILES.memory, `${input.instructions}\n`);
  await input.write(HOME_FILES.settings, json(settings));
  await input.write(HOME_FILES.overlay, json(overlay));
  await input.write(HOME_FILES.claudeJson, json(fixed.claudeJson));
  await input.write(HOME_FILES.mcp, json({ mcpServers: {} }));
  const command = launchCommand({
    binary,
    home: input.home,
    permissionMode: 'auto',
    // User-only setting sources, nothing approved and no folder added: this machine's project files (settings, hooks,
    // skills, agents) are never read, whoever wrote them. The trust answer above only keeps the screen away.
    pin: { documents: [], directories: [], content: false },
    conversation: input.conversation,
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.effort === undefined ? {} : { effort: input.effort }),
  });
  return {
    command: ['env', `CLAUDE_SECURESTORAGE_CONFIG_DIR=${signInStore(input.hostEnvironment)}`, ...command],
    execChain: ['env', 'sh', binary.slice(binary.lastIndexOf('/') + 1)],
  };
}

export const linkedLaunch: LinkedLaunchHalf = { harness: 'claude-code', keeps: ['projects'], build };
