// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/session/instruction.ts — MIT, Copyright (c) 2025 opencode. Changes: file access through an injected port; http(s) instruction URLs are not fetched (no network from the system prompt); only `system()` and `systemPaths()` are ported, not per-read instruction attachment.

/** The file system the instruction search needs; the adapter is the host (`readInstructions`). */
export interface InstructionFs {
  exists(path: string): Promise<boolean>;
  /** Contents, or `''` when unreadable (upstream swallows read errors). */
  read(path: string): Promise<string>;
  /** `name` in `start` and each parent up to and including `stop`, nearest first. Empty on any error. */
  findUp(name: string, start: string, stop: string): Promise<readonly string[]>;
  /** Files matching a glob-free basename pattern in `directory`; used for configured extra instruction files. */
  glob(pattern: string, directory: string): Promise<readonly string[]>;
  resolve(path: string): string;
}

export interface InstructionSearch {
  /** The work folder and its workspace root (the search never leaves them). */
  readonly directory: string;
  readonly worktree: string;
  /** Global instruction files, in priority order; the first one that exists is used. */
  readonly globalFiles: readonly string[];
  /** Extra instruction files from the launch (absolute, or relative to the work folder). URLs are ignored. */
  readonly extra?: readonly string[];
  /** The home directory `~/` expands to in `extra`. */
  readonly home?: string;
}

/** Project instruction file names, in the order upstream tries them; the first name with any match wins. */
const PROJECT_INSTRUCTION_FILES: readonly string[] = ['AGENTS.md', 'CLAUDE.md', 'CONTEXT.md'];

const isUrl = (item: string): boolean => item.startsWith('https://') || item.startsWith('http://');

/** The instruction files that apply, in the order they are read. Upstream `systemPaths`. */
export const instructionPaths = async (fs: InstructionFs, search: InstructionSearch): Promise<readonly string[]> => {
  const paths = new Set<string>();

  for (const file of search.globalFiles) {
    if (await fs.exists(file)) {
      paths.add(fs.resolve(file));
      break;
    }
  }

  // The first project-level match wins so AGENTS.md/CLAUDE.md from every ancestor do not stack.
  for (const name of PROJECT_INSTRUCTION_FILES) {
    const matches = await fs.findUp(name, search.directory, search.worktree);
    if (matches.length > 0) {
      for (const match of matches) paths.add(fs.resolve(match));
      break;
    }
  }

  for (const raw of search.extra ?? []) {
    if (isUrl(raw)) continue;
    const instruction = raw.startsWith('~/') && search.home !== undefined ? `${search.home}/${raw.slice(2)}` : raw;
    const matches = instruction.startsWith('/')
      ? await fs.glob(
          instruction.slice(instruction.lastIndexOf('/') + 1),
          instruction.slice(0, instruction.lastIndexOf('/')) || '/',
        )
      : await fs.findUp(instruction, search.directory, search.worktree);
    for (const match of matches) paths.add(fs.resolve(match));
  }

  return [...paths];
};

/** One system part per non-empty instruction file: `Instructions from: <path>\n<content>`. Upstream `system`. */
export const instructionParts = async (fs: InstructionFs, search: InstructionSearch): Promise<readonly string[]> => {
  const paths = await instructionPaths(fs, search);
  const files = await Promise.all(paths.map(path => fs.read(path)));
  return paths.flatMap((path, index) => (files[index] ? [`Instructions from: ${path}\n${files[index]}`] : []));
};
