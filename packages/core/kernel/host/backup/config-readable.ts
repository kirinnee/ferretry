/**
 * Whether the build that goes back can READ the configuration it would find. A way back leaves `config/` alone (a right
 * narrowed a minute ago must not widen again by itself), so a file the newer build wrote in a form this one refuses would
 * stay refused. That is told BEFORE anything moves, the same way a private file of a newer form is: the files, by name.
 * A file that is refused but is exactly what the copy holds is no news — the copy is of the same home this build left —
 * so only a refused file that DIFFERS from the copy stops a put-back. The older one lies in the copy.
 */
import type { ConfigDef } from '../../contract/define.ts';
import type { CopyDisk } from './disk.ts';
import { checkConfigText } from '../config/check.ts';

const LIMIT = 4 * 1024 * 1024;
const EXTENSION = /\.ya?ml$/u;

export interface ConfigSource {
  readonly id: string;
  readonly config?: readonly ConfigDef[] | undefined;
}

/** The config files (home-relative) this build declares and cannot read as they lie now, and differ from the copy. */
export async function unreadableConfig(
  disk: CopyDisk,
  home: string,
  copyFolder: string,
  sources: readonly ConfigSource[],
  binary: string,
): Promise<readonly string[]> {
  const names = new Set<string>();
  const defs: { def: ConfigDef; file: string }[] = [];
  for (const source of sources) {
    for (const def of source.config ?? []) {
      if (def.shape === 'file') defs.push({ def, file: def.file });
      else
        for (const entry of await disk.list(`${home}/config/${def.collection}`)) {
          const stem = entry.replace(EXTENSION, '');
          if (def.name.test(stem) || def.name.test(entry)) defs.push({ def, file: `${def.collection}/${entry}` });
        }
    }
  }
  for (const { def, file } of defs) {
    const text = await disk.readText(`${home}/config/${file}`, LIMIT);
    if (text === undefined) continue;
    if (checkConfigText(def as never, file, text, binary).ok) continue;
    const inCopy = await disk.readText(`${copyFolder}/config/${file}`, LIMIT);
    if (inCopy !== text) names.add(`config/${file}`);
  }
  return [...names].sort();
}
