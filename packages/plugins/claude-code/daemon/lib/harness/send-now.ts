import { SEND_NOW_CHORDS, type SendNowChord } from '@ferretry/core-ferrets/contract';

/**
 * HOW CLAUDE CODE IS SENT A MESSAGE WHILE IT WORKS.
 *
 * `C-x C-s` is Claude's `chat:sendNow` (Chat context): it cuts the running turn and submits what the composer holds, as ONE
 * new request. Measured on 2.1.337 and again on the pinned 2.1.353 (private tmux, private home, a fake model endpoint): the keys did not change. Enter mid-turn would hand the text to
 * Claude's own queue; `C-x Enter` is `chat:queueSubmit`; and a BARE `C-s` is `chat:stash` ("draft stashed"), which is why the
 * chord is always the pair, pressed as one key press, and never one key of it.
 */
export const SEND_NOW_CHORD: SendNowChord = SEND_NOW_CHORDS[0];

/**
 * The ferret's own `keybindings.json` as Ferretry writes it into a home that has none (a launch asserts the chord; a home's
 * own file gets only the chord merged in, `mergeKeybindings`), so nothing in that home can unbind or rebind the chord. Claude reads it from `CLAUDE_CONFIG_DIR`; measured: a `null` on the
 * chord left the text unsent, this binding sent it. The default already binds the chord: this is the pin, not the cause.
 */
export const SEND_NOW_KEYBINDINGS = `${JSON.stringify(
  { bindings: [{ context: 'Chat', bindings: { 'ctrl+x ctrl+s': 'chat:sendNow' } }] },
  null,
  2,
)}\n`;

const CHORD_KEY = 'ctrl+x ctrl+s';
const CHORD_ACTION = 'chat:sendNow';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The `keybindings.json` to write into a home that already has one: ONLY the send-now chord is set, and every other key,
 * block and top-level field stays as it was (a person's own shortcuts are theirs). A Chat block that binds the chord is
 * pointed at `chat:sendNow`; when none does, the first Chat block gains it, or a Chat block is added. `undefined` leaves the
 * file as it is: text that is not JSON, or JSON whose bindings are not the shape Claude reads, is never overwritten.
 */
export function mergeKeybindings(existing: string): string | undefined {
  let document: unknown;
  try {
    document = JSON.parse(existing);
  } catch {
    return undefined;
  }
  if (!isObject(document)) return undefined;
  const blocks = document['bindings'] ?? [];
  if (!Array.isArray(blocks) || !blocks.every(isObject)) return undefined;
  const chats = blocks.filter(block => block['context'] === 'Chat');
  if (!chats.every(block => block['bindings'] === undefined || isObject(block['bindings']))) return undefined;
  const bound = chats.filter(block => isObject(block['bindings']) && CHORD_KEY in block['bindings']);
  const targets = bound.length > 0 ? bound : chats.slice(0, 1);
  const next = blocks.map(block =>
    targets.includes(block)
      ? {
          ...block,
          bindings: { ...(block['bindings'] as Record<string, unknown> | undefined), [CHORD_KEY]: CHORD_ACTION },
        }
      : block,
  );
  if (targets.length === 0) next.push({ context: 'Chat', bindings: { [CHORD_KEY]: CHORD_ACTION } });
  return `${JSON.stringify({ ...document, bindings: next }, null, 2)}\n`;
}
