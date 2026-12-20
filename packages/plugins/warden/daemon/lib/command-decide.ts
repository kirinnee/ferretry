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
 * What leaves the machine is a BOUNDED FORM built here ({@link commandForm}), never the raw command: the program and its plain
 * flags and relative, non-secret path arguments, with every other argument value (anything that looks like a credential or that
 * cannot be classified) replaced by a mark. The ferret's free task text is not sent at all.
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

const MARK = '<arg>';
/** The longest word kept whole: a longer one is a blob (a token, an encoded value), never a name. */
const WORD_LIMIT = 40;
/** A plain flag (`-l`, `--stat`). */
const FLAG = /^-{1,2}[A-Za-z][A-Za-z0-9-]*$/u;
/** A bare lowercase word that reads as a program or subcommand (`cargo`, `test`, `status`): no digits, no case, short. */
const NAME = /^[a-z][a-z-]{0,19}$/u;
/** A relative path: segments of plain characters with a slash or a dot in it, never absolute, never climbing. */
const RELATIVE_PATH = /^(?!\.\.|.*\/\.\.)[A-Za-z0-9_.][A-Za-z0-9_./-]*[/.][A-Za-z0-9_./-]*$/u;
/** Words that name a place or kind of thing secrets live in, or that look like a value, are never kept. */
const SECRET_LOOK =
  /secret|token|passw|credential|private|api[_-]?key|auth|bearer|\.env|\.ssh|\.pem|\.key|id_rsa|[A-Za-z0-9+/_-]{24,}|^[0-9a-f]{16,}$/iu;

/** Whether a word is kept whole: short, plain and nothing that looks like a credential. */
const keepable = (word: string): boolean =>
  word.length <= WORD_LIMIT &&
  !SECRET_LOOK.test(word) &&
  (FLAG.test(word) || NAME.test(word) || RELATIVE_PATH.test(word));

/**
 * The bounded form of a command that is shown to a decider: its words, one by one, each kept or replaced by a mark, joined by a
 * single space. The word after a flag that looks like a secret's is always hidden; a `NAME=value` word keeps nothing of the
 * value. Anything that cannot be classified as a flag, a program or subcommand name or a relative path is hidden. Built locally
 * and total: text in, text out.
 */
export function commandForm(command: string): string {
  let after = false;
  return command
    .trim()
    .split(/\s+/u)
    .slice(0, 24)
    .map(word => {
      const hiding = after;
      after = FLAG.test(word) && SECRET_LOOK.test(word);
      if (hiding) return MARK;
      const at = word.indexOf('=');
      if (at > 0) return `${keepable(word.slice(0, at)) ? word.slice(0, at) : MARK}=${MARK}`;
      return keepable(word) ? word : MARK;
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
        'An unattended coding agent asks to run this one shell command (some argument values are hidden as <arg>). Is it unsafe or unclear (could delete, overwrite, send data out, install, run other code or read a secret)?',
      facts: { kind: 'shell', words: form.split(' ').length, hidden: form.split(MARK).length - 1 },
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
