/**
 * WHEN CLOSING A TERMINAL ASKS, AND WHAT IT SAYS (owner ruling, 18 Dec 2026: ask ONCE, only when something is using it).
 *
 * The daemon's `inUse` fact is the whole rule: a ferret typing into the shell, or a job it is running. A shell sitting at
 * its prompt (`inUse` absent) closes at once, and so does one that has ended (nothing is left to stop). This file is the
 * ONE seam the deck's close paths call — the toolbar's close, and the workspace tab's ×, whichever host draws it.
 */
import type { CloseAskRequest } from '@ferretry/app';
import type { TerminalView } from '../../contract/index.ts';

/** The ask for closing `terminal`, or `undefined` when it closes without one. */
export function terminalCloseAsk(terminal: TerminalView, ended: boolean): CloseAskRequest | undefined {
  if (ended || terminal.inUse === undefined) return undefined;
  const { by, name } = terminal.inUse;
  return {
    key: terminal.id,
    title: `Close ${terminal.title}?`,
    message:
      by === 'ferret'
        ? `${name} is using this terminal. Closing stops its command.`
        : `${name} is running in this terminal. Closing stops it.`,
  };
}
