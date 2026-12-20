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
 * THE FIXED LOCAL VOCABULARY: the only words that ever leave the machine, each in ONE position only.
 *
 * - the PROGRAM (word 0) is sent when it is a known program name;
 * - a SUBCOMMAND is sent only as the word right after the program it is BUILT IN to (`make build` names a target): a flag between could be one that takes a value there (`npm --workspace test`);
 * - a known BOOLEAN FLAG (one that takes no value) is sent while nothing but these three came before it, the program first.
 *
 * THE FIRST WORD WHOSE ROLE IS NOT PROVEN ENDS IT: an operand, an unknown flag (its value may be next), `--`, or any word with a character
 * the shell reads specially (a quote, an escape, an expansion, a separator: splitting on spaces no longer finds the real words). From there
 * on every word is a placeholder, flag-shaped ones included.
 *
 * Every other word is replaced by a placeholder for its KIND, whatever it looks like or spells: whatever follows a flag that may take a
 * value (any flag not in the boolean list), and every operand, is a placeholder even when it spells a known word. So a short credential
 * in any position (a positional, an option value, an assignment) cannot pass for a name: the test is position and membership, never shape.
 */
const PROGRAMS = new Set(
  'ls cat head tail wc grep rg find sort uniq diff echo printf test env which tsc biome eslint prettier knip task just make cmake git cargo go npm pnpm yarn bun deno node python pytest jq docker kubectl terraform gradle mvn dotnet'.split(
    ' ',
  ),
);
/**
 * Each program's OWN built-in subcommands. A program whose first word may be a name somebody chose (a make, task, just, gradle or mvn target,
 * a cmake folder, a yarn script) lists none, or only its built-in ones.
 */
const SUBCOMMANDS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries({
    git: 'status diff log show add init fetch pull push clone checkout branch commit merge rebase tag stash version help config',
    cargo: 'build test run check fmt clippy install add remove init fetch version help',
    go: 'build test run fmt list get install version help',
    npm: 'install run test start stop ls init version help config',
    pnpm: 'install run test add remove list init fetch',
    yarn: 'install run add remove init version help config',
    bun: 'install run test build add remove init',
    deno: 'run test check lint fmt install add remove init',
    docker: 'build run start stop tag push pull commit version',
    kubectl: 'get describe apply config version',
    terraform: 'plan apply init show fmt get version',
    dotnet: 'build test run add remove list help',
  }).map(([program, words]) => [program, new Set(words.split(' '))]),
);
/** Programs whose words are all text to print, flag-shaped ones included. */
const PRINTS = new Set(['echo', 'printf']);
/** Flags that take NO value. A flag not in this list may take one, so the word after it is never sent as a name. */
const BOOLEAN_FLAGS = new Set(
  '-h --help -v --version -q --quiet --verbose -a --all -l -r -R --force --dry-run --release --debug --watch --frozen-lockfile --no-color --json --short --stat --oneline --cached --staged --check --fix --write --noEmit --offline --workspace'.split(
    ' ',
  ),
);

/** A character the shell reads specially: from a word that holds one, words split on spaces are not the command's words. */
const SHELL_SPECIAL = /[\s"'`\\$;|&<>(){}[\]*?!#^]/u;

/** The placeholder a word that is not in its position's vocabulary becomes, by KIND. Total. */
function placeholder(word: string): string {
  if (word.startsWith('-')) return '<flag>';
  if (/^\+?\d+$/u.test(word)) return '<number>';
  if (/[/\\]|^[.~]/u.test(word)) return '<path>';
  return '<value>';
}

/**
 * The bounded form of a command that is shown to a decider: its words, each from the fixed vocabulary IN ITS POSITION or replaced by a
 * placeholder of its kind (`<flag>`, `<number>`, `<path>`, `<value>`, `<assign>`), joined by a single space. Built locally and total.
 */
export function commandForm(command: string): string {
  const words = command
    .trim()
    .split(/[ \t]+/u)
    .slice(0, WORD_CAP);
  // 'program': the next word may be a program; 'sub': a subcommand may come; 'flags': only boolean flags; 'closed': nothing is sent any more.
  let at: 'program' | 'sub' | 'flags' | 'closed' = 'program';
  let program = '';
  return words
    .map((token): string => {
      const eq = token.indexOf('=');
      if (SHELL_SPECIAL.test(token)) at = 'closed';
      if (token.startsWith('-')) {
        if ((at === 'sub' || at === 'flags') && BOOLEAN_FLAGS.has(token)) {
          at = 'flags';
          return token;
        }
        at = 'closed';
        return eq > 0 ? '<flag>=<value>' : '<flag>';
      }
      if (eq > 0) {
        // A leading plain assignment (`NAME=value cargo test`) keeps nothing, and the program may still come after it.
        if (at !== 'program') at = 'closed';
        return '<assign>';
      }
      if (at === 'program') {
        if (PROGRAMS.has(token)) {
          program = token;
          at = PRINTS.has(token) ? 'closed' : 'sub';
          return token;
        }
      } else if (at === 'sub' && SUBCOMMANDS.get(program)?.has(token) === true) {
        at = 'flags';
        return token;
      }
      at = 'closed';
      return placeholder(token);
    })
    .join(' ');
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
