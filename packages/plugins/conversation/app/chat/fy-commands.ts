/**
 * THE ONE READER OF "A FERRET ASKED FOR A CARD": the `fy show …` and `fy setting set …` commands of a shell call, also
 * inside a script that runs other things (`cd app && fy setting set …`, `. env.rc && fy show sign-in 2>&1`). A person
 * asked for something and the ferret says "press the card", so a command that ran must be found however it was wrapped.
 *
 * WHAT IT HANDS OUT IS THE WORDS AFTER `fy` AND NOTHING ELSE, and only of the commands in {@link CARD_COMMANDS}: never
 * the script, another command in it, or what anything printed. That is why it may read a mixed script where the slots'
 * whole-script rule (`slot-command.ts`) refuses one. The words are a ferret's: a card checks each against its own list,
 * reads the present state itself, and acts only on the person's press.
 *
 * It refuses what it cannot read literally. A word the shell would expand (`$`, a backtick), a quote that never closes,
 * a here-document with a bare tag (its body expands) or an indented one gives no command. Text that only LOOKS like a
 * command gives none either: an argument of another program, a here-document's body, a comment. A command that did not
 * run (`false && fy …`) cannot be told from one that did, which is why nothing may follow from it but a card.
 */
import type { ConversationRowFyCommand } from '../../contract/index.ts';
import { clientAt, CODEX_EXIT, shellCommandOf, simpleCommands } from './peer-delivery.ts';
import type { ToolCall } from './transcript-entries.ts';

/** The first words of a command that asks for a card. */
const CARD_COMMANDS: readonly (readonly string[])[] = [['show'], ['setting', 'set']];

/** More than a person's one sentence needs; what goes past a limit is not a card's command. */
const MAX_COMMANDS = 8;
const MAX_WORDS = 40;
const MAX_WORD_LENGTH = 2_000;

/** `$(cat <<TAG` or `$(cat <<-'TAG'`: the shell changes these bodies, and `simpleCommands` would hand them out as written. */
const CHANGED_HEREDOC = /\$\(cat <<(?:-|\s*\w)/u;

const asksForCard = (words: readonly string[]): boolean =>
  CARD_COMMANDS.some(first => first.every((word, index) => words[index] === word));

const stateOf = (result: ToolCall['result']): ConversationRowFyCommand['state'] => {
  if (result === undefined) return 'running';
  const exit = CODEX_EXIT.exec(result.text ?? '')?.[1];
  return result.isError === true || (exit !== undefined && exit !== '0') ? 'failed' : 'ended';
};

/** The card commands `call` ran, in order; empty for any other call. */
export const fyCommandsOf = (
  call: Pick<ToolCall, 'use' | 'result' | 'ts' | 'key' | 'callId' | 'orphanResult'>,
  clientName: string,
): readonly ConversationRowFyCommand[] => {
  if (call.orphanResult === true) return [];
  const script = shellCommandOf(call);
  if (script === undefined || !script.includes(clientName) || CHANGED_HEREDOC.test(script)) return [];
  const commands = simpleCommands(script);
  const found: ConversationRowFyCommand[] = [];
  commands.forEach((command, position) => {
    const start = clientAt(command, clientName);
    if (start === -1 || command.some(word => word.expanded)) return;
    const words = command.slice(start + 1).map(word => word.text);
    if (!asksForCard(words) || words.length > MAX_WORDS || words.some(word => word.length > MAX_WORD_LENGTH)) return;
    found.push({
      // The harness's own id where it gave one: a log read again numbers its rows anew, and a copied chat has the same calls.
      key: `${call.callId ?? call.key}#${String(position)}`,
      ...(call.ts === undefined ? {} : { ts: call.ts }),
      words,
      alone: commands.length === 1,
      state: stateOf(call.result),
    });
  });
  return found.slice(0, MAX_COMMANDS);
};
