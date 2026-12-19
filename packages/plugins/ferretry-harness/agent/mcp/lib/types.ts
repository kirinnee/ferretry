/** What this folder keeps to itself: the bounds it runs under (tests tighten them) and the cut-down results an app is handed. */
export interface McpLimits {
  readonly appCallTimeoutMs: number;
  readonly appCallMaxResultBytes: number;
  readonly modelCallTimeoutMs: number;
  readonly connectTimeoutMs: number;
  readonly resourceTimeoutMs: number;
  readonly maxAppBytes: number;
  readonly maxModelResultChars: number;
  readonly maxToolsPerServer: number;
}

/** A `tools/call` result cut to what an app may be handed: nothing but content, structured content and the error flag. */
export type AppToolResult = {
  content: { type: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/** A `resources/read` result cut to what an app may be handed: each item's uri, MIME type and body. */
export type AppReadResult = {
  contents: { uri: string; mimeType?: string; text?: string; blob?: string }[];
};
