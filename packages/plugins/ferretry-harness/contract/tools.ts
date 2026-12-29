import type { AppRef } from './mcp.ts';

/** A JSON Schema document, as a tool declares its input. Opaque to this contract. */
export type JsonSchema = { readonly [key: string]: unknown };

/** ACP's tool kinds a tool row can show. */
export const TOOL_KINDS = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'fetch', 'other'] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly input: JsonSchema;
  readonly kind: ToolKind;
  /** Its calls are asked about whatever its kind: a tool that may change something and has no kind that says so. */
  readonly asks?: true;
}

export type ToolOutcome =
  | { readonly ok: true; readonly text: string; readonly app?: AppRef }
  | { readonly ok: false; readonly text: string };

export interface ToolHost {
  list(): readonly ToolSpec[];
  /** Runs one tool. Never throws for a tool's own failure (that is `ok: false`); an aborted `signal` ends it early. */
  call(name: string, input: unknown, signal: AbortSignal): Promise<ToolOutcome>;
}

/** What a tool may touch and how it reports. A tool never reaches outside `cwd` and `readableRoots`. */
export interface ToolContext {
  /** The ferret's work folder: where relative paths resolve and the only place a tool may write. */
  readonly cwd: string;
  /** Absolute folders a tool may READ besides `cwd` (the ferret's home, the skills folders). */
  readonly readableRoots: readonly string[];
  /** Aborts the whole turn; a tool in flight stops what it started. */
  readonly signal: AbortSignal;
  /** Records a short note in the session's journal (a spilled output's path, a truncation); never a secret. */
  readonly note: (text: string) => void;
}
