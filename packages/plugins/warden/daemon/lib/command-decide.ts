/**
 * COMMAND DECIDE: who answers a command prompt the fixed rules have no opinion on (design: how-it-works "Who decides").
 *
 * The first decider, the fixed rules (`command-judge.ts`), has already run: a command it SAFE-listed or named a kind for never
 * gets here. What is left is `other`: a command the allowlist does not name and no loose reading classifies. Then:
 *
 *   THE DECISION API (fast, cheap): it may only say NO. A refusal is no risk. Pressing Yes on a command is the risky act, and no
 *   model has that authority in this slice: a model's "safe" is NOT a Yes, it is simply no opinion, and the rules' refusal stands.
 *   NOBODY ANSWERED (no key, over budget, timed out, below the confidence floor, a call that threw): no opinion; the prompt is
 *   refused. Silence is a refusal, never a Yes.
 *
 * What leaves the machine is a BOUNDED FORM built here ({@link commandForm}), never the raw command: only words from a FIXED LOCAL
 * VOCABULARY (known program names, subcommands and flags, tested by membership, never by shape); every other word is replaced by a
 * placeholder of its kind. The ferret's free task text is not sent at all.
 *
 * Pure but for its one port.
 */
import type { DecisionAnswer, DecisionRequest } from '../../contract/index.ts';
import { REFUSAL_HINTS, type CommandJudgement } from './command-judge.ts';

/** What a decider is asked about: the command (judged raw). The ferret's task is NOT sent (free text cannot be scrubbed). */
export interface CommandDecideInput {
  readonly command: string;
}

/** A refusal and who made it. A decider has no way to say Yes. */
export type CommandDecision = Extract<CommandJudgement, { readonly safe: false }> & { readonly by: 'jev' };

export interface CommandDecidePorts {
  /** The decision API's answer, or `null` for no answer (never configured, no key, budget, failure, or below the confidence floor). */
  ask(request: DecisionRequest): Promise<DecisionAnswer | null>;
}

/** The longest command read: past this many words the rest is dropped. */
const WORD_CAP = 24;

/**
 * THE FIXED LOCAL VOCABULARY: the only words that ever leave the machine. Program names, their well-known subcommands and well-known
 * flags, written here and nowhere else. A word is sent only if it is spelled exactly like one of these; every other word is replaced by a
 * placeholder for its KIND, whatever it looks like, so a short credential in any position (a positional, an option value, an assignment)
 * cannot pass for a name: the test is membership, never shape.
 */
const PROGRAMS = new Set(
  'ls cat head tail wc grep rg find sort uniq diff echo printf test env which tsc biome eslint prettier knip task just make cmake git cargo go npm pnpm yarn bun deno node python pytest jq docker kubectl terraform gradle mvn dotnet'.split(
    ' ',
  ),
);
const SUBCOMMANDS = new Set(
  'build test run check lint fmt format clippy status diff log show install add remove start stop list ls get describe apply plan init fetch pull push clone checkout branch commit merge rebase tag stash version help config'.split(
    ' ',
  ),
);
const FLAGS = new Set(
  '-h --help -v --version -q --quiet --verbose -a --all -l -r -R -n -p -f --force -d --dry-run --release --debug --watch --frozen-lockfile --no-color --color --json --short --stat --oneline --cached --staged --check --fix --write --noEmit --offline --workspace'.split(
    ' ',
  ),
);

/** The placeholder a word that is not in the vocabulary becomes, by KIND. Total. */
function placeholder(word: string): string {
  if (word.startsWith('-')) return '<flag>';
  if (/^\+?\d+$/u.test(word)) return '<number>';
  if (/[/\\]|^[.~]/u.test(word)) return '<path>';
  return '<value>';
}

/** One word: itself when it is in the fixed vocabulary, else its kind's placeholder. An assignment keeps nothing. */
const word = (token: string): string => {
  const at = token.indexOf('=');
  if (at > 0 && !token.startsWith('-')) return '<assign>';
  if (at > 0) return `${FLAGS.has(token.slice(0, at)) ? token.slice(0, at) : '<flag>'}=<value>`;
  return PROGRAMS.has(token) || SUBCOMMANDS.has(token) || FLAGS.has(token) ? token : placeholder(token);
};

/**
 * The bounded form of a command that is shown to a decider: its words, each from the fixed vocabulary or replaced by a placeholder of
 * its kind (`<flag>`, `<number>`, `<path>`, `<value>`, `<assign>`), joined by a single space. Built locally and total.
 */
export function commandForm(command: string): string {
  return command.trim().split(/\s+/u).slice(0, WORD_CAP).map(word).join(' ');
}

/** The one question every ask carries. "Yes" (wake) means NOT safe. */
export function commandRequest(input: CommandDecideInput): DecisionRequest {
  const form = commandForm(input.command);
  return {
    case: 'command',
    text: `Command: ${form}`,
    context: {
      question:
        'An unattended coding agent asks to run this one shell command (words it cannot name are shown only as their kind: <flag>, <number>, <path>, <value>, <assign>). Is it unsafe or unclear (could delete, overwrite, send data out, install, run other code or read a secret)?',
      facts: { kind: 'shell', words: form.split(' ').length, hidden: form.split('<').length - 1 },
    },
  };
}

/** The decision for a command the rules left open: a refusal, or `undefined` when no decider refused (the rules' refusal stands). */
export async function decideCommand(
  ports: CommandDecidePorts,
  input: CommandDecideInput,
): Promise<CommandDecision | undefined> {
  const api = await ports.ask(commandRequest(input)).catch(() => null);
  return api?.verdict === 'wake' ? { safe: false, kind: 'other', hint: REFUSAL_HINTS.other, by: 'jev' } : undefined;
}
