import type { VerbInvocation } from '@ferretry/kernel/manifest';
import { RUNTIME_CHANNELS, type RuntimeChannel } from '@ferretry/core-ferrets/contract';
import type { RuntimeView } from '../../../contract/index.ts';
import { runChange } from '../fleet/account-change.ts';
import { flagOn, flagText, positional, writeFlags } from '../fleet/account-commands.ts';
import { type AccountCommandDeps, AccountCommandError } from '../fleet/account-ports.ts';
import { parseReason, parseUntil } from '../fleet/disable-until.ts';
import { supportedHarnessKeys } from '../../../contract/harness-words.ts';
import { SETTLE_EXIT } from '../../../contract/settle-exit.ts';
import { renderRuntime, renderRuntimeList } from './render.ts';

/** One runtime by its stored name, else by the name the owner gave it (ignoring case), or a refusal naming the list command. */
async function findRuntime(deps: AccountCommandDeps, name: string): Promise<RuntimeView> {
  const { runtimes } = await deps.gateway.runtimes();
  const runtime =
    runtimes.find(entry => entry.name === name) ??
    runtimes.find(entry => entry.label?.toLowerCase() === name.toLowerCase());
  if (runtime === undefined) {
    throw new AccountCommandError(
      `There is no runtime called "${name}". See them all with \`${deps.binaryName} runtime ls\`.`,
    );
  }
  return runtime;
}

/** `runtime ls`: the Runtimes tab in a terminal. */
export async function runtimeLs(deps: AccountCommandDeps, invocation: VerbInvocation): Promise<void> {
  const catalog = await deps.gateway.runtimes();
  deps.out.report(
    flagOn(invocation.options, 'json') ? JSON.stringify(catalog, null, 2) : renderRuntimeList(catalog, deps.binaryName),
  );
}

/** The tool this machine knows by its key or label ("copilot", "GitHub Copilot"), installed or not, else nothing. */
async function knownTool(deps: AccountCommandDeps, word: string) {
  const wanted = word.trim().toLowerCase();
  const { tools } = await deps.gateway.machine();
  return tools.find(tool => tool.harness === wanted || tool.label.toLowerCase() === wanted);
}

/** `runtime add <name> (--login <id> | --harness <tool>) [--profile <name>] [--label <name>] [--model <id>] [--add-another]`. */
export async function runtimeAdd(deps: AccountCommandDeps, invocation: VerbInvocation): Promise<void> {
  const { options } = invocation;
  const name = positional(invocation, 0, 'runtime to add');
  const login = flagText(options, 'login');
  const word = flagText(options, 'harness');
  const profile = flagText(options, 'profile');
  const label = flagText(options, 'label');
  const model = flagText(options, 'model');
  const tool = word === undefined ? undefined : await knownTool(deps, word);
  if (word !== undefined && tool === undefined) {
    const known = (await deps.gateway.machine()).tools.map(item => item.harness).join(', ');
    throw new AccountCommandError(`${word} is not a tool this machine knows. The tools are: ${known}.`);
  }
  // A tool whose own CLI holds the machine's sign-in takes no login; any other still needs one.
  const machineTool = tool?.signIn === 'machine' ? tool : undefined;
  if (login === undefined && machineTool === undefined)
    throw new AccountCommandError(
      tool === undefined
        ? 'Say which login it uses: --login <id>.'
        : `${tool.label} signs in with a login, not on this machine itself: say which one with --login <id>.`,
    );
  // A tool beyond Claude Code and Codex runs on a plain profile; with none named, one named for the tool is made (or reused).
  const plain = tool !== undefined && !(supportedHarnessKeys() as readonly string[]).includes(tool.harness);
  if (profile === undefined && !plain)
    throw new AccountCommandError(
      'Say which profile it uses: --profile <name>. (For a tool other than Claude Code and Codex, name it with --harness <tool> and leave the profile out: a plain one is made.)',
    );
  const profileName = profile ?? tool?.harness ?? '';
  const reuse = (await deps.gateway.profiles()).profiles.some(item => item.name === profileName);
  await runChange(deps, {
    change: {
      kind: 'runtime.put',
      name,
      // The daemon spends no login record for a machine sign-in; its credential id is the tool's own key.
      credential: machineTool?.harness ?? login ?? '',
      ...(tool === undefined ? {} : { harness: tool.harness }),
      profile: profileName,
      ...(profile === undefined && plain && !reuse ? { createPlainProfile: true as const } : {}),
      create: true,
      namedByOwner: true,
      ...(label === undefined ? {} : { label }),
      ...(model === undefined ? {} : { model }),
      ...(flagOn(options, 'add-another') ? { addAnother: true } : {}),
    },
    destructive: false,
    options: writeFlags(options),
  });
}

/**
 * `runtime settle <name> --pid <pid>`: what a launch file runs before it starts its tool. It says nothing when all is well; the exit code
 * is the answer (`SETTLE_EXIT`), and a refusal is one sentence.
 */
export async function runtimeSettle(deps: AccountCommandDeps, invocation: VerbInvocation): Promise<void> {
  const pid = Number(flagText(invocation.options, 'pid'));
  if (!Number.isSafeInteger(pid) || pid <= 1)
    throw new AccountCommandError('A start file runs this by itself: say its --pid.');
  const settled = await deps.gateway.settle(positional(invocation, 0, 'runtime to settle'), pid);
  if (settled.outcome === 'refused') deps.out.error(settled.reason);
  deps.out.setExitCode(SETTLE_EXIT[settled.outcome]);
}

/** `runtime show <name>`: one runtime, its stack, models and fixed layer. */
export async function runtimeShow(deps: AccountCommandDeps, invocation: VerbInvocation): Promise<void> {
  const found = await findRuntime(deps, positional(invocation, 0, 'runtime to show'));
  deps.out.report(flagOn(invocation.options, 'json') ? JSON.stringify(found, null, 2) : renderRuntime(found));
}

/** The word `--channel` takes, or a refusal naming the three. */
function channelWord(text: string): RuntimeChannel {
  const word = RUNTIME_CHANNELS.find(channel => channel === text);
  if (word === undefined)
    throw new AccountCommandError(`--channel is one of ${RUNTIME_CHANNELS.join(', ')} (not "${text}").`);
  return word;
}

/** `runtime set <name> [--login <id>] [--profile <name>] [--label <name>] [--channel default|typed|protocol]`. */
export async function runtimeSet(deps: AccountCommandDeps, invocation: VerbInvocation): Promise<void> {
  const { options } = invocation;
  const current = await findRuntime(deps, positional(invocation, 0, 'runtime to change'));
  const { name } = current;
  const login = flagText(options, 'login');
  const profile = flagText(options, 'profile');
  const channelText = flagText(options, 'channel');
  const label = flagText(options, 'label');
  if (login === undefined && profile === undefined && channelText === undefined && label === undefined) {
    throw new AccountCommandError('Say what to change: --login or --profile (or --label, --channel).');
  }
  const channel = channelText === undefined ? undefined : channelWord(channelText);
  if (channel !== undefined)
    await runChange(deps, {
      change: { kind: 'runtime.channel', name, channel },
      destructive: false,
      options: writeFlags(options),
    });
  if (label !== undefined)
    await runChange(deps, {
      change: { kind: 'runtime.label', name, label },
      destructive: false,
      options: writeFlags(options),
    });
  if (login === undefined && profile === undefined) return;
  await runChange(deps, {
    change: {
      kind: 'runtime.put',
      name,
      credential: login ?? current.credential.id,
      profile: profile ?? current.profile,
      create: false,
    },
    destructive: true,
    options: writeFlags(options),
  });
}

/** `runtime disable <name> [--until <when>] [--reason <text>]`. */
export async function runtimeDisable(deps: AccountCommandDeps, invocation: VerbInvocation): Promise<void> {
  const { options } = invocation;
  const { name } = await findRuntime(deps, positional(invocation, 0, 'runtime to switch off'));
  const reason = parseReason(flagText(options, 'reason'));
  const until = flagText(options, 'until');
  await runChange(deps, {
    change: {
      kind: 'runtime.disable',
      name,
      ...(reason === undefined ? {} : { reason }),
      ...(until === undefined ? {} : { until: parseUntil(until, deps.now?.()) }),
    },
    destructive: false,
    options: writeFlags(options),
  });
}

/** `runtime enable <name>`. */
export async function runtimeEnable(deps: AccountCommandDeps, invocation: VerbInvocation): Promise<void> {
  const { name } = await findRuntime(deps, positional(invocation, 0, 'runtime to switch on'));
  await runChange(deps, {
    change: { kind: 'runtime.enable', name },
    destructive: false,
    options: writeFlags(invocation.options),
  });
}

/** `runtime rename <name> <new-name>`. */
export async function runtimeRename(deps: AccountCommandDeps, invocation: VerbInvocation): Promise<void> {
  const name = positional(invocation, 0, 'runtime to rename');
  const to = positional(invocation, 1, 'new name it gets');
  await runChange(deps, {
    change: { kind: 'runtime.rename', name, to },
    destructive: true,
    options: writeFlags(invocation.options),
  });
}

/** `runtime rm <name>`. */
export async function runtimeRm(deps: AccountCommandDeps, invocation: VerbInvocation): Promise<void> {
  await runChange(deps, {
    change: { kind: 'runtime.remove', name: positional(invocation, 0, 'runtime to remove') },
    destructive: true,
    options: writeFlags(invocation.options),
  });
}
