// The strict tools' shapes. The contract types (`ToolHost`, `ToolSpec`, `ToolOutcome`, `ToolContext`) are FH-0's; this
// file only adds what the tools themselves need on top of `ToolContext`, built by `strictTools`' caller (strict mode).
import type { ToolContext } from '../../contract/index.ts';

export type { JsonSchema, ToolContext, ToolHost, ToolOutcome, ToolSpec } from '../../contract/index.ts';

export interface TodoItem {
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
  /**
   * A LIVE record whose values are masked too (read on every use): the launch's whole environment, the provider key included, and the key a
   * renewal brought later. Never handed to bash. Absent, only `shellEnv` and the process environment are read.
   */
  readonly maskEnv?: Readonly<Record<string, string | undefined>>;
  /** Exact variable names never handed to bash (the provider key variable, …). */
  readonly secretEnvNames?: readonly string[];
  /** Path to `rg`; default: looked up on PATH; `false` forces the JavaScript fallback (tests). */
  readonly ripgrep?: string | false;
  /** Replaces global `fetch` (tests). */
  readonly fetch?: typeof fetch;
  /** Called with the whole list after every `todowrite`. */
  readonly onTodos?: (todos: readonly TodoItem[]) => void;
};
