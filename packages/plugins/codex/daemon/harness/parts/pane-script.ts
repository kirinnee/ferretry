import type { RootHandle } from '@ferretry/kernel/contract';

/** The start script of a protocol launch, in the ferret's own Codex home (mode 0600). */
export const PANE_SCRIPT_FILE = 'fy-pane.sh';

/**
 * The words that run a protocol launch's script: `sh <file>`, the file written fresh for THIS launch. The script's text
 * stays off the command line, where it stood for as long as the ferret lived: everybody on the computer can read command
 * lines, and a search by name (`pkill -f wait`) hit every Codex ferret through the words of its script.
 *
 * What is run is always the text handed in: whatever lay at the name before is replaced, and when the file cannot be
 * written the script goes on the command line as it always did (`sh -c`), said once. So a file a ferret left there is
 * never started, and a start is never refused over it.
 */
export async function paneScriptWords(
  home: () => Promise<RootHandle>,
  script: string,
  warn: (why: string) => void,
): Promise<readonly string[]> {
  try {
    const root = await home();
    const file = root.resolve(PANE_SCRIPT_FILE);
    if (!file.ok) throw new Error(String(file.error));
    // A name that is not a plain file (a link, a folder) is not ours to write through.
    const found = await root.lstat(file.value);
    if (found !== undefined && found.kind !== 'file') throw new Error('something that is no file has its name');
    await root.writeText(file.value, script, { mode: 0o600 });
    return ['sh', file.value];
  } catch (error) {
    warn(error instanceof Error ? error.message : 'unknown');
    return ['sh', '-c', script];
  }
}
