import { SEND_NOW_CHORDS, type SendNowChord } from '@ferretry/core-ferrets/contract';

/**
 * HOW CLAUDE CODE IS SENT A MESSAGE WHILE IT WORKS.
 *
 * `C-x C-s` is Claude's `chat:sendNow` (Chat context): it cuts the running turn and submits what the composer holds, as ONE
 * new request. Measured on 2.1.337 (private tmux, private home, a fake model endpoint). Enter mid-turn would hand the text to
 * Claude's own queue; `C-x Enter` is `chat:queueSubmit`; and a BARE `C-s` is `chat:stash` ("draft stashed"), which is why the
 * chord is always the pair, pressed as one key press, and never one key of it.
 */
export const SEND_NOW_CHORD: SendNowChord = SEND_NOW_CHORDS[0];

/**
 * The ferret's own `keybindings.json`, written whole at every launch (a launch asserts it; nothing is merged), so a person's
 * bindings in that home cannot unbind or rebind the chord. Claude reads it from `CLAUDE_CONFIG_DIR`; measured: a `null` on the
 * chord left the text unsent, this binding sent it. The default already binds the chord: this is the pin, not the cause.
 */
export const SEND_NOW_KEYBINDINGS = `${JSON.stringify(
  { bindings: [{ context: 'Chat', bindings: { 'ctrl+x ctrl+s': 'chat:sendNow' } }] },
  null,
  2,
)}\n`;
