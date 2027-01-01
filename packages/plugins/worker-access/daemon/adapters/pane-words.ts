import { randomBytes } from 'node:crypto';
import type { StatePort } from '@ferretry/kernel/contract';
import { PaneWords } from '../../contract/index.ts';

/**
 * The word a pane comes in with: 32 random bytes in a file of its own, which only this user reads. The pane is given the file's path and never the
 * word, for the words of a program are shown to everybody on the computer.
 */
export const paneWords = (state: Pick<StatePort, 'write' | 'pathOf' | 'remove' | 'list'>) => ({
  make: async (): Promise<{ readonly word: string; readonly path: string }> => {
    const name = randomBytes(12).toString('hex');
    const word = randomBytes(32).toString('hex');
    await state.write(PaneWords, word as never, name);
    return { word, path: state.pathOf(PaneWords, name) };
  },
  drop: async (path: string): Promise<void> => {
    await state.remove(PaneWords, path.slice(path.lastIndexOf('/') + 1)).catch(() => undefined);
  },
  /** What a daemon that ended in between left behind. No word in it counts any more. */
  sweep: async (): Promise<void> => {
    for (const name of await state.list(PaneWords).catch(() => []))
      await state.remove(PaneWords, name).catch(() => undefined);
  },
});
