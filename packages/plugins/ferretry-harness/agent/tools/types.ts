// The part of strict mode's tool types the shared masker (`mask.ts`) reads. PR D's `types.ts` is a superset of this file (it adds
// the tools' own shapes); when both are merged, take D's.
import type { ToolContext } from '../../contract/index.ts';

interface TodoItem {
  readonly content: string;
  readonly status: string;
  readonly priority: string;
}

/** `ToolContext` plus the fields only the strict tools read. */
export type StrictToolContext = ToolContext & {
  /** `FY_AGENT_HOME`: tool output spills to `<home>/tool-output`, skills load from `<home>/skills`. */
  readonly home: string;
  /** Extra roots writes may reach, besides `cwd`. Also readable. */
  readonly writableRoots?: readonly string[];
  /** Overrides `<home>/skills`. */
  readonly skillsDir?: string;
  /** The environment a bash call gets. Default: the process environment minus credential-looking names. */
  readonly shellEnv?: Readonly<Record<string, string | undefined>>;
  /** Exact variable names never handed to bash (the provider key variable, …). */
  readonly secretEnvNames?: readonly string[];
  /** Path to `rg`; default: looked up on PATH; `false` forces the JavaScript fallback (tests). */
  readonly ripgrep?: string | false;
  /** Replaces global `fetch` (tests). */
  readonly fetch?: typeof fetch;
  /** Called with the whole list after every `todowrite`. */
  readonly onTodos?: (todos: readonly TodoItem[]) => void;
};
