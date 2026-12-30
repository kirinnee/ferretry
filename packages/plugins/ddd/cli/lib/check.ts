import type { ProjectContext } from '../../contract/index.ts';

/**
 * WHICH IMPORTS CROSS A BORDER NOBODY AGREED TO: from a file of one context into a folder of another that `uses` does not name, or past the
 * door (`through`) it names. It TELLS and never locks. It reads import lines and nothing else, so what it says is a hint for a reader, never a
 * proof that no border is crossed: a call over HTTP, a table two parts share and a name built at run time stand in no import line.
 */
export const CHECK_LIMITS = { files: 5_000, fileBytes: 256 * 1024, listBytes: 1024 * 1024, told: 40 } as const;

export interface CrossingImport {
  readonly file: string;
  readonly line: number;
  readonly from: string;
  readonly into: string;
  readonly target: string;
  /** The door `CONTEXTS.yaml` names, where the import goes past it; none when it names no use at all. */
  readonly door?: string;
}

const SOURCE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|go|rs|java|kt|kts|scala|rb|php|cs|swift|dart|ex|exs|c|cc|cpp|h|hpp)$/iu;
/** A name as git lists it: one with letters beyond ASCII stands in quotes, each byte of them as three digits (`"caf\303\251.ts"`). */
export const listedName = (line: string): string => {
  const name = /^"(.*)"$/u.exec(line.trim())?.[1];
  if (name === undefined) return line.trim();
  const bytes = [...name.matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/gu)].flatMap(([, octal, escaped, plain]) =>
    octal === undefined ? [...new TextEncoder().encode(escaped ?? plain ?? '')] : [Number.parseInt(octal, 8)],
  );
  return new TextDecoder().decode(Uint8Array.from(bytes));
};

export const isSource = (path: string): boolean => SOURCE.test(path);

/** `a/./b/../c` as `a/c`; `undefined` when it leaves the project. */
const flat = (path: string): string | undefined => {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.pop() === undefined) return undefined;
  }
  return parts.join('/');
};

const stands = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);

/** Whose a path is: the longest folder counts, and of two contexts that name the same one the first in the file. */
export const contextAt = (contexts: readonly ProjectContext[], path: string): ProjectContext | undefined => {
  let best: { readonly context: ProjectContext; readonly folder: string } | undefined;
  for (const context of contexts)
    for (const folder of context.folders)
      if (stands(path, folder) && folder.length > (best?.folder.length ?? 0)) best = { context, folder };
  return best?.context;
};

/** What a script takes in by name: behind `from`, a bare `import`, or in `import(…)` and `require(…)`. Any other quoted word of the line says nothing. */
const NAMED = /(?:\bfrom|^\s*import|\b(?:import|require)\s*\()\s*["']([^"'\n]{1,300})["']/gu;
/** A line of another language that takes something in, by its first word. */
const TAKES = /^\s*(?:import|from|use|using|require\w*|include\w*|#\s*include|alias|pub use)\b/u;
const QUOTED = /["']([^"'\n]{1,300})["']/gu;
/** `from services.stock.api import x`, `use crate::stock::api`, `import com.shop.stock.Api`. */
const DOTTED = /\b\p{L}[\p{L}\p{N}_]*(?:(?:\.|::|\\)\p{L}[\p{L}\p{N}_]*)+/gu;

/** A line that is a comment, or the middle of one: `// import x from …`. */
const COMMENT = /^\s*(?:\/\/|\/?\*|#(?!\s*include))/u;

/** The paths one line takes in: a relative one from its file on, any other as it is written. */
const pathsOf = (line: string, file: string): readonly { readonly path: string; readonly whole: boolean }[] => {
  if (line.length > 2_000 || COMMENT.test(line)) return [];
  const named = [...line.matchAll(NAMED)].map(match => match[1] ?? '');
  if (named.length === 0 && !TAKES.test(line)) return [];
  const quoted = named.length > 0 ? named : [...line.matchAll(QUOTED)].map(match => match[1] ?? '');
  const here = file.split('/').slice(0, -1).join('/');
  if (quoted.length > 0)
    return quoted.flatMap(name => {
      const relative = name.startsWith('.');
      // One bare word is a package of somebody else (`events`), also where a context has a folder of that name.
      if (!relative && !name.includes('/')) return [];
      const path = flat(relative ? `${here}/${name}` : name);
      return path === undefined || path === '' ? [] : [{ path, whole: relative }];
    });
  return [...line.matchAll(DOTTED)].map(match => ({ path: match[0].replaceAll(/\.|::|\\/gu, '/'), whole: false }));
};

/** Whose the taken path is. One that is no relative path counts from the folder on that a context names: `example.com/shop/services/stock/api`. */
const takenFrom = (
  contexts: readonly ProjectContext[],
  { path, whole }: { readonly path: string; readonly whole: boolean },
): { readonly context: ProjectContext; readonly path: string } | undefined => {
  const own = contextAt(contexts, path);
  if (own !== undefined || whole) return own === undefined ? undefined : { context: own, path };
  for (const context of contexts)
    for (const folder of context.folders) {
      // One word is too little to know a folder by: "stock" may be a package of somebody else.
      if (!folder.includes('/')) continue;
      const at = `/${path}/`.indexOf(`/${folder}/`);
      if (at >= 0) return { context: contextAt(contexts, path.slice(at)) ?? context, path: path.slice(at) };
    }
  return undefined;
};

/** A path without the end that says its language, so that `stock/api` and `stock/api.ts` are one door. */
const bare = (path: string): string => path.replace(/\/index(?:\.\w+)?$/u, '').replace(/\.\w+$/u, '');
/** Whether `through` is a place in the other context at all; "the order event" is a sentence, and nothing is held against it. */
const doorOf = (through: string | undefined, into: ProjectContext): string | undefined => {
  const path = through === undefined ? undefined : flat(through.trim());
  return path !== undefined && into.folders.some(folder => stands(path, folder)) ? path : undefined;
};

/** The imports of one file that cross a border nobody agreed to. */
export function crossingsOf(
  contexts: readonly ProjectContext[],
  file: string,
  text: string,
): readonly CrossingImport[] {
  const path = flat(file);
  const from = path === undefined ? undefined : contextAt(contexts, path);
  if (path === undefined || from === undefined) return [];
  return text.split('\n').flatMap((line, at) =>
    pathsOf(line, path).flatMap(taken => {
      const other = takenFrom(contexts, taken);
      if (other === undefined || other.context.name === from.name) return [];
      const uses = from.uses.filter(use => use.context === other.context.name);
      const doors = uses.map(use => doorOf(use.through, other.context));
      if (doors.some(door => door === undefined || stands(bare(other.path), bare(door)))) return [];
      const door = doors[0];
      return [
        {
          file: path,
          line: at + 1,
          from: from.name,
          into: other.context.name,
          target: other.path,
          ...(door === undefined ? {} : { door }),
        },
      ];
    }),
  );
}

export interface CheckResult {
  readonly crossings: readonly CrossingImport[];
  /** Source files that stand in a context and were read. */
  readonly read: number;
  /** What was not looked at, in plain lines. */
  readonly notes: readonly string[];
}

const files = (count: number): string => `${count} ${count === 1 ? 'file' : 'files'}`;

export const checkText = ({ crossings, read, notes }: CheckResult): string =>
  [
    ...crossings
      .slice(0, CHECK_LIMITS.told)
      .map(
        ({ file, line, from, into, target, door }) =>
          `${file}:${line} ${from} takes from ${into} (${target}): ${door === undefined ? `${from} does not name ${into} under "uses"` : `past the door it names, ${door}`}`,
      ),
    ...(crossings.length > CHECK_LIMITS.told ? [`… and ${crossings.length - CHECK_LIMITS.told} more`] : []),
    crossings.length === 0
      ? `No import of the ${files(read)} read crosses a border that is not agreed. Only import lines were read.`
      : `${crossings.length} of the imports in the ${files(read)} read ${crossings.length === 1 ? 'crosses' : 'cross'} a border that is not agreed. It stops nothing: go through the other part's door, name the use in the contexts file, or say why in your result.`,
    ...notes,
  ].join('\n');
