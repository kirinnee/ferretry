import { stripVTControlCharacters } from 'node:util';
import type { HarnessScreenReader, HarnessScreenReading } from '@ferretry/core-ferrets/contract';

const UNKNOWN: HarnessScreenReading = { working: true, atPrompt: false, composer: null };

/** A full-width horizontal rule: what the documented prompt panel is drawn between. */
const RULE = /^\s*[─━]{8,}\s*$/u;
/** The documented first row of the prompt box: `> Describe your next engineering task here...`. */
const PROMPT_ROW = /^\s*>(?: (.*))?$/u;
/** A numbered choice (`> 1. Yes, allow creation`) is a permission panel's selected row, never the composer. */
const CHOICE_ROW = /^\s*>\s*\d+\.\s/u;
/** Questions agy's permission and diff panels ask; a frame that shows one is not an idle prompt. */
const QUESTION = /Accept this file edit\?|Allow creation of this file\?|\(y\/n\)|\[y\/n\]/iu;
/** The empty prompt's placeholder: the default hint, or the active mode's (`Auto mode: edits & … (shift+tab to cycle)`). */
const PLACEHOLDER =
  /^(?:Describe your next engineering task here(?:\.\.\.|…)|[A-Za-z][A-Za-z -]* mode: .*\(shift\+tab to cycle\))$/u;
/** Where the typed text starts on the first row: after `> `. */
const TEXT_COLUMN = 2;

/**
 * Best effort from agy's DOCUMENTED prompt box (antigravity.google/docs/cli/prompting, `modes`): a sticky panel drawn between
 * two horizontal rules whose first row starts `> `, with the status line below it. No real screen was captured (the CLI needs
 * the owner's sign-in; README Known gaps), so this reads only that shape and refuses everything else: no rules, a question
 * panel, a numbered choice, a cursor outside the panel or an unplaced cursor all leave the frame unreadable, and Ferrets then
 * sends no automatic keys. It cannot tell a streaming turn from an idle one (agy keeps the panel while it works), so it
 * never says the agent is busy; a message sent then is queued by agy's own setting.
 */
export const antigravityScreen: HarnessScreenReader = {
  key: 'antigravity',
  read({ visible, attributed, cursorX, cursorY }) {
    if (attributed !== undefined && stripVTControlCharacters(attributed) !== visible) return UNKNOWN;
    const lines = visible.replaceAll('\r\n', '\n').split('\n');
    if (lines.some(line => QUESTION.test(line))) return UNKNOWN;
    const closing = lines.findLastIndex(line => RULE.test(line));
    const opening = closing < 1 ? -1 : lines.findLastIndex((line, index) => index < closing && RULE.test(line));
    if (opening < 0 || closing - opening < 2) return UNKNOWN;
    const first = lines[opening + 1] ?? '';
    if (CHOICE_ROW.test(first) || !PROMPT_ROW.test(first)) return UNKNOWN;
    if (cursorX === undefined || cursorY === undefined) return UNKNOWN;
    if (cursorY <= opening || cursorY >= closing || cursorX < TEXT_COLUMN) return UNKNOWN;
    const rows = lines.slice(opening + 1, closing);
    const text = rows
      .map((row, index) => (index === 0 ? row.replace(/^\s*>\s?/u, '') : row.replace(/^ {0,2}/u, '')).trimEnd())
      .join('\n')
      .trim();
    // Only an untouched cursor over the exact documented hint is a placeholder; the same words typed are a draft.
    const placeholder =
      text === '' ? false : PLACEHOLDER.test(text) && cursorY === opening + 1 && cursorX === TEXT_COLUMN;
    return { working: false, atPrompt: true, composer: { text, placeholder, pasted: false } };
  },
};
