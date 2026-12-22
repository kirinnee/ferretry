import { ESTIMATE_BYTES_PER_TOKEN } from '../../../contract/index.ts';

/** The estimated tokens of `bytes` of text or JSON: a size attributed by counting, never a measured figure. */
export const estimatedTokens = (bytes: number): number => Math.ceil(bytes / ESTIMATE_BYTES_PER_TOKEN);

/** Built-in tools whose result is a file's content: what the transcript calls a read of a file. */
const FILE_READ_TOOLS = new Set(['read', 'view', 'read_file', 'view_file', 'open_file', 'notebookread', 'cat']);

const MCP_NAME = /^mcp__(.+?)__(.+)$/u;

/** The MCP server an `mcp__server__tool` name belongs to; `null` for a built-in tool. */
export const serverOf = (tool: string): string | null => MCP_NAME.exec(tool)?.[1] ?? null;

/** How a server's name is compared: a launch names it one way and a harness's tool names spell it another. */
export const serverKey = (name: string): string =>
  name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '_')
    .replaceAll(/^_+|_+$/gu, '');

/** The tool that loads a skill by name. */
export const isSkillTool = (tool: string): boolean => tool.toLowerCase() === 'skill';

/** Whether a tool's result is a file's content (a built-in read), as against any other tool result. */
export const isFileRead = (tool: string): boolean => FILE_READ_TOOLS.has(tool.toLowerCase());

/** Tools that run a shell command line, in the spellings Claude Code and Codex use (`exec` is Codex's code mode). */
const SHELL_TOOLS = new Set([
  'bash',
  'shell',
  'exec_command',
  'local_shell',
  'run_shell_command',
  'execute_bash',
  'container.exec',
  'exec',
]);

/** Whether a tool runs a shell command line (its own list: Conversation's reader keeps the same one, and plugins share no code). */
export const isShellTool = (tool: string): boolean => SHELL_TOOLS.has(tool.toLowerCase());

/**
 * The tools whose open call is a question or an approval waiting for a person: Command cost counts no run for them. Time's own
 * list (`time/fold.ts`) names the same three; the two meet in one place after the Time branches have merged.
 */
const QUESTION_TOOLS = new Set(['askuserquestion', 'request_user_input', 'exitplanmode']);
export const isQuestionTool = (tool: string): boolean => QUESTION_TOOLS.has(tool.toLowerCase());
