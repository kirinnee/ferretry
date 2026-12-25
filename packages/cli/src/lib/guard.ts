/**
 * The client guard (§9.6): before every route call, tool call and subscription, every core package (`CORE_IDS`) and the
 * owning plugin must be present, on, and carry the same effective contract hash this `fy` was compiled with. A core
 * piece that differs blocks everything, whatever a plugin itself needs. Otherwise the call is blocked WITHOUT being
 * sent and fails `plugin_paused`. Pure: the inventory is passed in.
 */
import { CORE_IDS, KERNEL_REFUSALS, PROTOCOL, type PluginInventory, WORK_PLUGINS } from '@ferretry/kernel/contract';
import { EXIT, ShellError } from './errors.ts';

type EntryReason = 'missing' | 'off' | 'different';

/** One package's own standing on the daemon. */
export type PluginVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'daemon-older' | 'daemon-newer' | EntryReason };

export type GuardVerdict =
  | PluginVerdict
  /** A core package is not as this `fy` was built: nothing may be sent. `core` names it, `why` says how. */
  | { readonly ok: false; readonly reason: 'core'; readonly core: string; readonly why: EntryReason };

/** The compiled-in contract hash of each plugin of this `fy`. */
export type CompiledContracts = Readonly<Record<string, string>>;

export function judgePlugin(inventory: PluginInventory, compiled: CompiledContracts, id: string): PluginVerdict {
  if (inventory.protocol < PROTOCOL) return { ok: false, reason: 'daemon-older' };
  if (inventory.protocol > PROTOCOL) return { ok: false, reason: 'daemon-newer' };
  const entry = inventory.plugins.find(candidate => candidate.id === id);
  if (entry === undefined) return { ok: false, reason: 'missing' };
  if (!entry.on) return { ok: false, reason: 'off' };
  const ours = compiled[id];
  if (ours === undefined || ours !== entry.contract) return { ok: false, reason: 'different' };
  return { ok: true };
}

/**
 * The verdict for one call owned by `id`: the protocol, then EVERY core package, then `id` itself. A core package this
 * `fy` has no compiled hash for counts as different: guessing wrong in that direction sends to a daemon nobody checked.
 */
export function judgeCall(inventory: PluginInventory, compiled: CompiledContracts, id: string): GuardVerdict {
  for (const core of CORE_IDS) {
    const verdict = judgePlugin(inventory, compiled, core);
    if (verdict.ok) continue;
    if (verdict.reason === 'daemon-older' || verdict.reason === 'daemon-newer') return verdict;
    return { ok: false, reason: 'core', core, why: verdict.reason };
  }
  return judgePlugin(inventory, compiled, id);
}

/** What a ferret is told instead of a command that restarts the owner's daemon or turns a plugin on: that is not its to do. */
const TELL_SOMEONE = 'Tell your lead or the owner.';

/**
 * What to say, in the owner's words, with the command that fixes it. For `core`, `title` and `id` name the core package.
 * `inPane` is a ferret's own pane: it must never be told to restart the owner's daemon or to turn a plugin on, so it is
 * told what is wrong and to tell its lead or the owner. A person at the terminal keeps the words with the command.
 */
export function pausedSentence(
  verdict: Extract<GuardVerdict, { ok: false }>,
  title: string,
  id: string,
  binary: string,
  inPane = false,
): string {
  switch (verdict.reason) {
    case 'daemon-older':
      return inPane
        ? `This daemon needs an update before ${binary} can talk to it. ${TELL_SOMEONE}`
        : `This daemon needs an update before ${binary} can talk to it: restart it on the new build with \`${binary} daemon restart\`.`;
    case 'daemon-newer':
      return inPane
        ? `This daemon is newer than ${binary}, which needs an update to use it. ${TELL_SOMEONE}`
        : `This daemon is newer than ${binary}: update ${binary} to use it.`;
    case 'missing':
      return inPane
        ? `This daemon does not have ${title}. ${TELL_SOMEONE}`
        : `This daemon does not have ${title}: update the daemon, then try again (\`${binary} daemon restart\`).`;
    case 'off':
      // Board, Agenda and Topics come on together with the one `work` switch. `plugin on` is the one command for every state of
      // the file: it writes `work: on` when needed and restarts the daemon, because the daemon picks its plugins at boot.
      if (inPane)
        return WORK_PLUGINS.includes(id)
          ? `${title} is off until Work is turned on (Board, Agenda and Topics come on together). ${TELL_SOMEONE}`
          : `${title} is turned off. ${TELL_SOMEONE}`;
      return WORK_PLUGINS.includes(id)
        ? `${title} is off until you turn Work on: \`${binary} plugin on ${id}\` (Board, Agenda and Topics come on together; it restarts the daemon).`
        : `${title} is turned off: turn it on with \`${binary} plugin on ${id}\`.`;
    case 'different':
      return inPane
        ? `${title} differs between ${binary} and the daemon. ${TELL_SOMEONE}`
        : `${title} differs between ${binary} and the daemon: restart the daemon with \`${binary} daemon restart\`.`;
    case 'core':
      if (inPane)
        return verdict.why === 'missing'
          ? `This daemon does not have ${title}, which everything needs, so ${binary} sends nothing to it. ${TELL_SOMEONE}`
          : `${title}, which everything needs, ${verdict.why === 'off' ? 'is not running on this daemon' : `differs between ${binary} and the daemon`}, so ${binary} sends nothing to it. ${TELL_SOMEONE}`;
      return verdict.why === 'missing'
        ? `This daemon does not have ${title}, which everything needs, so ${binary} sends nothing to it: update the daemon, then try again (\`${binary} daemon restart\`).`
        : `${title}, which everything needs, ${verdict.why === 'off' ? 'is not running on this daemon' : `differs between ${binary} and the daemon`}, so ${binary} sends nothing to it: restart the daemon with \`${binary} daemon restart\`, or update ${binary}.`;
  }
}

/** Thrown where a blocked call would have been sent. `code` is `plugin_paused`, a client-side code only. */
export class PluginPausedError extends ShellError {
  readonly code = KERNEL_REFUSALS.pluginPaused.code;

  constructor(
    readonly plugin: string,
    readonly reason: Extract<GuardVerdict, { ok: false }>['reason'],
    message: string,
    /** Whether the block means ANOTHER BUILD than this fy's (see {@link otherBuildOf}); a package turned off is a choice. */
    readonly otherBuild = false,
  ) {
    super(message, EXIT.unavailable);
    this.name = 'PluginPausedError';
  }
}

/** The key this process remembers "the protocol matched" by (every package id is a different string). */
const PROTOCOL_SEEN = '*protocol';

/** What a passing call proved: the protocol, every core package and the owner. */
export const provenBy = (id: string): readonly string[] => [PROTOCOL_SEEN, ...CORE_IDS, id];

/**
 * What a blocked call still proved. A plugin-level block was reached only after the protocol and every core package
 * passed; a protocol or core block proves nothing here (the packages before it are not told apart).
 */
export const provenDespite = (verdict: Extract<GuardVerdict, { ok: false }>, id: string): readonly string[] =>
  verdict.reason === 'core' || verdict.reason === 'daemon-older' || verdict.reason === 'daemon-newer'
    ? []
    : provenBy(id).filter(key => key !== id);

/**
 * The one thing a blocked call is about, when the block means ANOTHER BUILD than the one this fy was built with: the
 * protocol, a core package or the owner differing, missing or on another protocol. A package turned off is a choice,
 * not a build, and has none.
 */
export function otherBuildOf(verdict: Extract<GuardVerdict, { ok: false }>, id: string): string | undefined {
  switch (verdict.reason) {
    case 'daemon-older':
    case 'daemon-newer':
      return PROTOCOL_SEEN;
    case 'core':
      return verdict.why === 'off' ? undefined : verdict.core;
    case 'missing':
    case 'different':
      return id;
    case 'off':
      return undefined;
  }
}

/** What to say when the machine changed under a command that had already found it matching. It names no restart. */
export function machineUpdatedSentence(binary: string): string {
  return `The machine was updated while this ${binary} command was running, so nothing more was sent: run the command again.`;
}

/**
 * Thrown instead of {@link PluginPausedError} when a later check finds another build than the one this process had
 * already seen match. `code` is `machine_updated`, a client-side code only. This process is the old build: running it
 * again is the whole remedy.
 */
export class MachineUpdatedError extends ShellError {
  readonly code = KERNEL_REFUSALS.machineUpdated.code;

  constructor(
    readonly plugin: string,
    message: string,
  ) {
    super(message, EXIT.unavailable);
    this.name = 'MachineUpdatedError';
  }
}
