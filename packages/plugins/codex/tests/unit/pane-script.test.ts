import { describe, expect, test } from 'bun:test';
import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import { PANE_SCRIPT_FILE, paneScriptWords } from '../../daemon/harness/parts/pane-script.ts';

const FILE = `/h/f/${PANE_SCRIPT_FILE}` as FencedPath;
const SCRIPT = "{\necho 'wait for status'\n}\n";

/** A home that holds one name; what is written, and with which mode, is kept. */
function homeWith(found: string | undefined, change: Partial<Record<keyof RootHandle, unknown>> = {}) {
  const wrote: { path: string; text: string; mode: number | undefined }[] = [];
  const root = {
    resolve: (name: string) => ok(`/h/f/${name}`),
    lstat: async () => (found === undefined ? undefined : { kind: found }),
    writeText: async (path: string, text: string, options?: { mode?: number }) =>
      void wrote.push({ path, text, mode: options?.mode }),
    ...change,
  } as unknown as RootHandle;
  return { root, wrote };
}

describe('paneScriptWords', () => {
  for (const found of [undefined, 'file'])
    test(`writes the script for this launch and names the file only (${found ?? 'nothing'} there before)`, async () => {
      const { root, wrote } = homeWith(found);
      const said: string[] = [];
      expect(
        await paneScriptWords(
          async () => root,
          SCRIPT,
          why => said.push(why),
        ),
      ).toEqual(['sh', FILE]);
      expect(wrote).toEqual([{ path: FILE, text: SCRIPT, mode: 0o600 }]);
      expect(said).toEqual([]);
    });

  for (const [what, home, why] of [
    ['a link has the name', async () => homeWith('symlink').root, 'something that is no file has its name'],
    ['a folder has the name', async () => homeWith('directory').root, 'something that is no file has its name'],
    ['the name cannot be placed', async () => homeWith(undefined, { resolve: () => err('outside') }).root, 'outside'],
    [
      'the write fails',
      async () => homeWith(undefined, { writeText: () => Promise.reject(new Error('disk full')) }).root,
      'disk full',
    ],
    // A port may throw what is no Error.
    ['there is no home', () => Promise.reject('gone'), 'unknown'],
  ] as const)
    test(`never runs a file it did not write: ${what}, so the script goes on the command line and it is said`, async () => {
      const said: string[] = [];
      expect(await paneScriptWords(home, SCRIPT, reason => said.push(reason))).toEqual(['sh', '-c', SCRIPT]);
      expect(said).toEqual([why]);
    });
});
