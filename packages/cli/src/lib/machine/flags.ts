import type { VerbInvocation } from '@ferretry/kernel/manifest';
import { harnessWords, type SetupTool } from '@ferretry/plugin-runtimes/contract';
import { optionOn } from '../argv.ts';
import { MachineCommandError, type MachineWriteOptions } from './ports.ts';

/** The write flags as the verb carries them: `--dry-run`, `-y`/`--yes`, `--json`. */
export function writeFlags(invocation: VerbInvocation): MachineWriteOptions {
  return {
    ...(optionOn(invocation, 'dry-run') ? { dryRun: true } : {}),
    ...(optionOn(invocation, 'yes') || optionOn(invocation, 'y') ? { yes: true } : {}),
    ...(optionOn(invocation, 'json') ? { json: true } : {}),
  };
}

/**
 * Every value of a repeatable option, in the order given. The shell reads one value per `--name`, so a list is
 * `--skip mcp/notes --skip hooks/guard`; a value-less `--name` is refused rather than read as an empty list.
 */
export function optionList(invocation: VerbInvocation, name: string): readonly string[] {
  const value = invocation.options[name];
  if (value === undefined || value === false) return [];
  if (value === true) throw new MachineCommandError(`--${name} needs an item after it.`);
  return typeof value === 'string' ? [value] : [...value];
}

/** The word a person types for a tool: the CLI's own name for it when Runtimes has one (`claude`), else its key. */
const toolWord = (tool: { readonly harness: string }): string =>
  harnessWords(tool.harness)?.commandWord ?? tool.harness;

/** The word that names every missing tool except an opt-in one. */
const ALL_TOOLS = 'all';

/** The short ways a person may name a tool besides its key: its label and the CLI's own command word. */
const aliasesOf = (tool: SetupTool): readonly string[] => [tool.label.toLowerCase(), toolWord(tool)];

/** A tool as the list names it in a refusal: its key (the word that always selects it) and its label. */
const candidateOf = (tool: SetupTool): string => `${tool.harness} (${tool.label})`;

/** One tool a person asked for, and whether they named it (`all` alone asks for it without naming it). */
export interface PickedTool {
  readonly tool: SetupTool;
  /** True when a word named this tool; false when only `all` reached it, so an install it cannot do is skipped, not failed. */
  readonly named: boolean;
}

/**
 * The tools a person named, read against the daemon's own list (the scan), and `all` is every missing tool that is not
 * opt-in. A word is read in two steps, so the result never depends on the order the scan listed the tools in: first a
 * tool's own key (`claude-code`, always unique, always selects that tool whatever else is called by the same word), then
 * its label or command word (`claude`). An alias that two or more tools answer to is refused BEFORE anything is sent,
 * naming each candidate by its key. A key that is also another tool's alias selects the tool with that key; `onShadow`
 * says so, naming the other tool and the key that selects it. A word that names none is refused in words listing the
 * ones that do, never read as a default.
 */
export function resolveTools(
  words: readonly string[],
  tools: readonly SetupTool[],
  onShadow: (note: string) => void = () => undefined,
): readonly PickedTool[] {
  const picked = new Map<SetupTool, boolean>();
  const pick = (tool: SetupTool, named: boolean): void => void picked.set(tool, (picked.get(tool) ?? false) || named);
  for (const typed of words) {
    const word = typed.trim().toLowerCase();
    if (word === ALL_TOOLS) {
      for (const tool of tools) if (!tool.installed && tool.optIn !== true) pick(tool, false);
      continue;
    }
    const byKey = tools.filter(candidate => candidate.harness.toLowerCase() === word);
    const byAlias = tools.filter(candidate => aliasesOf(candidate).includes(word));
    const hits = byKey.length > 0 ? byKey : byAlias;
    if (hits.length > 1)
      throw new MachineCommandError(
        `"${typed}" names more than one tool: ${hits.map(candidateOf).join(', ')}. Nothing was installed. ` +
          `Type the key of the one you mean (${hits.map(tool => tool.harness).join(' or ')}).`,
      );
    const [tool] = hits;
    if (tool === undefined)
      throw new MachineCommandError(
        `"${typed}" is not a tool this machine knows: use ${[...tools.map(toolWord), ALL_TOOLS].join(', ')}.`,
      );
    if (byKey.length > 0)
      for (const other of byAlias)
        if (other !== tool)
          onShadow(
            `"${typed}" is the key of ${candidateOf(tool)}, not ${other.label}: type ${other.harness} for ${other.label}.`,
          );
    pick(tool, true);
  }
  return [...picked].map(([tool, named]) => ({ tool, named }));
}

/** A local file a person named, refused in words when it cannot be read. */
export async function readLocalFile(read: (path: string) => Promise<string>, path: string): Promise<string> {
  try {
    return await read(path);
  } catch {
    throw new MachineCommandError(`Could not read ${path}.`);
  }
}

/**
 * Refuses a word the verb has no place for, BEFORE anything is read or sent. The shell reads one value per `--name`, so
 * the old variadic form `--skip a b` leaves `b` behind as a positional; dropping it silently would apply the rest of the
 * command without it. `expected` is how many positionals the verb takes.
 */
export function refuseLeftoverWords(
  invocation: VerbInvocation,
  expected: number,
  verb: string,
  binaryName: string,
): void {
  const left = invocation.args.slice(expected);
  if (left.length === 0) return;
  throw new MachineCommandError(
    `${binaryName} ${verb} has no place for ${left.map(word => `"${word}"`).join(', ')}. Nothing was applied. ` +
      `A list option is repeated, one value each time (--skip a --skip b), not given several values (--skip a b).`,
  );
}

/**
 * Refuses a switch that took the word after it as its value (`--yes claude`): the shell cannot tell a switch from an
 * option with a value, so the word would be lost and the switch left off. Nothing is run.
 */
export function refuseSwallowingSwitches(
  invocation: VerbInvocation,
  switches: readonly string[],
  binaryName: string,
): void {
  for (const name of switches) {
    const value = invocation.options[name];
    const text = typeof value === 'string' ? value : Array.isArray(value) ? (value[0] as string) : undefined;
    if (text === undefined || text === 'true' || text === 'false') continue;
    throw new MachineCommandError(
      `--${name} is a switch and took "${text}" as its value, so it is not on and "${text}" was not read as an ` +
        `argument. Nothing was applied. Write the arguments first (${binaryName} machine … ${text} --${name}), or end ` +
        `the switches with --.`,
    );
  }
}

/** The switches every machine write takes. */
export const WRITE_SWITCHES = ['dry-run', 'yes', 'y', 'json'] as const;
