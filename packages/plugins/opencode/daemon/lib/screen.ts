import type { HarnessScreenReader, HarnessScreenReading } from '@ferretry/core-ferrets/contract';
import { stripVTControlCharacters } from 'node:util';

const UNKNOWN: HarnessScreenReading = { working: true, atPrompt: false, composer: null };

/** Foreground at one column in tmux's attributed capture. Only measured true-colour ink is accepted. */
function foreground(line: string, column: number): string | undefined {
  let color: string | undefined;
  let cell = 0;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: reads ANSI SGR from the attributed terminal capture
  for (const token of line.matchAll(/\x1b\[([0-9;]*)m|([^\x1b])/gu)) {
    if (token[1] !== undefined) {
      const codes = token[1].split(';').map(Number);
      for (let i = 0; i < codes.length; i++) {
        if (codes[i] === 0 || codes[i] === 39) color = undefined;
        if (codes[i] === 38 && codes[i + 1] === 2) {
          color = codes.slice(i + 2, i + 5).join(',');
          i += 4;
        }
      }
    } else if (cell++ === column) return color;
  }
  return undefined;
}

/** OpenCode's footer while a turn runs: `esc interrupt`, and `esc again to interrupt` once Esc was pressed (editor.rs, v2.4.5). */
const RUNNING = /\besc (?:again to )?interrupt\b/u;
/** The metadata line under the composer: `Build [auto] · <model> …`. */
const BUILD = /^\s*┃\s+Build\s+(?:auto\s+)?·/u;
/**
 * Under 44 columns OpenCode drops the agent label and the provider (metadata.rs `layout`), leaving `[auto] <model>`.
 * Only a composer border narrower than that may carry this line, so a wide pane still has to say `Build`.
 */
const COMPACT = /^\s*┃\s+(?:auto\s+)?[^\s·]/u;
const NARROW = 44;
const narrow = (border: string) => [...border.trim()].length < NARROW;
const WORKING: HarnessScreenReading = { working: true, atPrompt: false, composer: null };

/**
 * The measured full-screen composer: 2.4.2's start screen (footer `shift+tab agents  ctrl+p commands`) and the pinned
 * 2.4.5 after a turn (footer `<folder>:<branch>  <tokens>  ctrl+p commands`, `tests/fixtures/tui-2.4.5/`). A footer that
 * says `esc interrupt` (or `esc again to interrupt`) is a running turn, never a prompt. A narrow pane hides the
 * `ctrl+p commands` hint (prompt_footer.rs `layout`), so the footer is then the first non-blank line under the composer. Unknown screens remain unreadable, with no automatic keys.
 */
export const opencodeScreen: HarnessScreenReader = {
  key: 'opencode',
  read({ visible, attributed, cursorX, cursorY }) {
    if (attributed !== undefined && stripVTControlCharacters(attributed) !== visible) return UNKNOWN;
    const lines = visible.replaceAll('\r\n', '\n').split('\n');
    const closing = lines.findLastIndex(line => /^\s*╹▀{3,}/u.test(line));
    const below = closing < 2 ? [] : lines.slice(closing + 1, closing + 4);
    const footer = below.find(line => line.includes('ctrl+p commands')) ?? below.find(line => line.trim() !== '');
    if (footer === undefined) return UNKNOWN;
    if (RUNNING.test(footer)) return WORKING;
    const status = lines[closing - 1];
    if (status === undefined || !(BUILD.test(status) || (narrow(lines[closing] ?? '') && COMPACT.test(status))))
      return UNKNOWN;
    let first = closing - 2;
    while (first > 0 && /^\s*┃/u.test(lines[first - 1] ?? '')) first--;
    const rows = lines.slice(first, closing - 1);
    if (cursorY === undefined || cursorX === undefined || cursorY < first || cursorY >= closing - 1) return UNKNOWN;
    const cursorLine = lines[cursorY] ?? '';
    const bar = cursorLine.indexOf('┃');
    if (bar < 0 || cursorX < bar + 3) return UNKNOWN;
    const text = rows
      .map(line =>
        line
          .slice(line.indexOf('┃') + 1)
          .replace(/^ {0,2}/u, '')
          .trimEnd(),
      )
      .join('\n')
      .trim();
    let placeholder: boolean | undefined;
    const ink = foreground(attributed?.replaceAll('\r\n', '\n').split('\n')[cursorY] ?? '', bar + 3);
    if (text === '') placeholder = false;
    else if (ink === '255,255,255') placeholder = false;
    else if (ink === '128,128,128' && cursorX === bar + 3 && /^Ask anything…\s+"[^"\n]*"$/u.test(text))
      placeholder = true;
    return { working: false, atPrompt: true, composer: { text, placeholder, pasted: false } };
  },
};
