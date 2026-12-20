import { ESTIMATE_BYTES_PER_TOKEN } from '../../../contract/index.ts';

/** The estimated tokens of `bytes` of text or JSON: a size attributed by counting, never a measured figure. */
export const estimatedTokens = (bytes: number): number => Math.ceil(bytes / ESTIMATE_BYTES_PER_TOKEN);

/** Built-in tools whose result is a file's content: what the transcript calls a read of a file. */
const FILE_READ_TOOLS = new Set(['read', 'view', 'read_file', 'view_file', 'open_file', 'notebookread', 'cat']);

const MCP_NAME = /^mcp__(.+?)__(.+)$/u;

/** The MCP server an `mcp__server__tool` name belongs to; `null` for a built-in tool. */
export const serverOf = (tool: string): string | null => MCP_NAME.exec(tool)?.[1] ?? null;

/** Whether a tool's result is a file's content (a built-in read), as against any other tool result. */
export const isFileRead = (tool: string): boolean => FILE_READ_TOOLS.has(tool.toLowerCase());
